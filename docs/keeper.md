# The keeper: agent processes that outlive a restart

## The problem

helm restarts on every **Update**, often a dozen times a day. A restart ended
every agent's process, and helm resumed each session that was mid-turn with a
new turn: the agent re-read its whole context (often 400k–600k tokens) only to
carry on. On a busy day those resumed turns were about 40% of an account's
usage. Leaving requests that wait for the user open across a restart (and
**Update when idle**) took away the worst of it. A session genuinely mid-turn
still paid.

## The design

A small, long-lived process, `src/keeper/keeper.ts`, owns the agent processes of
the providers that speak a protocol of their own over stdio. Today that is
Antigravity (`agy acp`). helm starts it, but it is not helm's child in any way
that matters: it runs in a process group of its own, so it outlives helm.

- **It knows no protocol.** It starts a program, writes the lines helm gives it
  to its stdin, and numbers each line of its stdout. It keeps the lines helm has
  not acknowledged, and the lines helm asked it to hold (a request still
  unanswered), for whichever helm attaches next. It imports nothing, so its code
  almost never changes. Its files are named with `KEEPER_VERSION`; a helm with
  another version starts a keeper of its own, and the old one's processes are
  treated as a restart always treated them.
- **The driver is unchanged above the `RpcProcess` seam** (`json-rpc.ts`). A
  kept process is an `RpcProcess` whose messages come through the keeper
  (`src/keeper/client.ts`). `RpcConnection` acknowledges each message once it is
  handled.
- **helm stopping lets go instead of killing.** The ACP driver puts together any
  message half received, and detaches. The process runs on. A turn may end while
  helm is down: its lines wait in the keeper.
- **helm starting takes them up** (`#keptAtStart`, then the driver's `adopt`). A
  session whose process the keeper kept is not cut off: no turn-cut-off note, no
  resume, and its status stands. The driver replays what it missed, so each
  event is stored once. The answer to the prompt the previous helm sent ends
  that turn: its request id is unknown to the new connection, so
  `RpcConnection.onStray` takes it, and the new connection numbers its requests
  past the old ones.
- **Permission requests survive.** The held request is given again. The host
  finds the pending held act with the same tool call and digest
  (`#onPermissionRequest`) and waits on it again. The user's answer goes to the
  process that asked, and the call runs: nothing is asked twice, and the agent
  never knows. An answer given in the moment before the request comes again
  waits for it briefly (`#answerHeldAct`).
- **helm's tools reconnect.** A kept process's MCP server is `tool-pipe.ts`,
  connected to helm's loopback tool socket. helm listens on the port it had last
  time (`data/tools.port`), and the adopting driver leases the session's tools
  again under the key the pipe still presents. The key is kept only in the
  keeper's memory, as the process's `meta`, never on disk. The pipe reconnects
  for up to five minutes. A tool call in flight when helm went away is answered
  with an error saying so, so the agent does not wait for ever.

## The rules it keeps

- **The vendor's own binary**, through its official interface: the keeper runs
  exactly the command the driver would have run, with the same environment.
- **127.0.0.1 only.** The keeper listens on a loopback port it picks (Deno would
  need the exact path of a Unix socket in helm's start command). The port is
  written to `keeper-v<version>.port` in the data directory. Every connection
  must first present the key in `keeper-v<version>.key`, which is written there
  mode 0600. A wrong key is closed without a word. Like `data/local-key`, this
  does not stand against a process running as the same user.
- **The event log stays append-only and verbatim.** Lines that arrive while helm
  is down are stored when the next helm reads them, as they were written.

## Caps, not guards

- A process nobody has attached to for 30 minutes is killed. So is one whose
  unread output passes 64 MB.
- The keeper exits once it has kept nothing for a minute.
- An exited process is forgotten once an attached helm has been told.
- A process whose session is archived, gone, or on another provider is ended at
  the next start.
- A trial start (port 0) has no keeper, and never touches the running helm's.
- If the keeper is not there (killed, crashed, a new version), helm treats the
  sessions as a restart always did: cut off, and resumed.

## What it does not cover yet

- **Claude.** The Agent SDK's `query()` runs inside helm. Its permission
  callback, its hooks and helm's in-process tools are functions in helm's
  process, and the SDK cannot attach to a process already running. Keeping
  Claude would mean running the SDK in the keeper, with every callback a round
  trip to helm, or driving `claude`'s stream-json mode without the SDK.
- **Codex.** `codex app-server` is JSON-RPC over stdio like ACP, so it fits the
  same seam. It needs its driver's own `adopt` (thread and turn state, and its
  approval requests).

`keeper: false` in `helm.config.json` turns it off.
