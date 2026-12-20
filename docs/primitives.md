# helm's primitives

Five concepts the code already implies, and the invariant each keeps, written
down so that a feature is built on them and code that breaks one is seen as a
bug. This describes what exists, and where it falls short; it is not a roadmap.

## 1. Need: what waits on the human has one shape

`NeedItem`, `NeedKind` and `NeedAction` (`src/host/types.ts`), built by
`needsFor()` (`src/host/needs.ts`) and read through `HostApi.needs()`. A need
names its session, its kind (a held permission, a question, a pitch, a send, a
burn flag…) and the actions that resolve it. Resolving one is always an ordinary
command through `HostApi.execute()`; `buildResolveCommand()`
(`src/web/api-v1.ts`) is the one map from a need and an action to that command.

**Invariant.** A question to the human is durable: it is worked out from the log
and the store's held acts, never held in memory alone, so a restart shows it
again; and its answer returns to the agent as the human's words.

**Where it falls short.**

- Closed for a question that may take days: a page-bodied question is an open
  panel plus a wait (`open_panel`, then `park_until` on `panel-sent`), durable
  and answered by the user's message (`docs/agent-panels.md`). `show_panel`
  stays a held tool call, for an answer expected now: it ends with its turn or
  after 24 hours, and a restart drops it (`detachable()`, `src/host/host.ts`).
- The page does not read `NeedItem`. It derives its own Needs you from session
  records (`src/shared/attention.ts`, `src/client/attention.ts`), sharing the
  host's rules for quiet and folded asks but not its list. Two derivations of
  one concept can drift. For a page-bodied question the two agree on which
  session asks and differ in two details (`docs/agent-panels.md`, step 7).

## 2. Origin: every input says who said it

`InputOrigin` (`src/host/types.ts`), on `native.origin` of every input event:
`human`, `relay`, `bus`, `system`, `external`. The host sets it, never the
sender. `fromHuman()` (`src/host/bus.ts`) is the one test of "is this the user".

**Invariant.** Only the human's own words count as the human's: only they are
read for steers, pass a gate that asks for the user, are offered by
`owner_messages`, or give a family its unattended turns back. A label only
weakens as it travels (`docs/agent-bus.md`, "Authority").

**Where it falls short.** Nothing known. Input through `/api/v1` with a scoped
token used to be logged as the human's; it is now `external`
(`docs/api-tokens.md`). Two edges remain: prompts a token sent before that are
in the log as `human` and are read as written, and the Codex and ACP drivers'
own wording of a denial still says "the user".

## 3. Start: a session is born from a recipe, by a known origin

`StartCommand` (`src/host/types.ts`), run by `#startSession()`
(`src/host/host.ts`). The recipe is a directory, provider, profile, model, mode,
sandbox and instructions; a template (`SessionTemplate`) is a saved recipe. The
page, `/api/v1`, a parent's `spawn_session`, the red CI fixer, spare-quota runs
and feedback all issue the same command, each under its own `issuedBy`.

**Invariant.** One command starts every session, its issuer is known, and what
it may start is bounded by what the user wrote in config: a child never gets
more than its parent, another repository waits for the user's tap.

**Where it falls short.**

- Closed: a scoped token used to start a session in any directory, and is now
  confined to the directories named when it was minted, under a mode ceiling
  (`docs/api-tokens.md`). Still open: a token with `sessions:write` can prompt,
  interrupt or archive any session in its workspace, wherever it works.
- Two kinds of session are made without the command: the tool-less sessions helm
  runs for claims, and a sub-agent promoted to a session of its own
  (`promote-subagent`). Both call `Store.createSession()` directly.

## 4. Address: a sender names it, helm resolves it

An address is `"parent"` or a session id. `#reach()` (`src/host/bus.ts`) is the
one place that turns it into a session and says what that session is to the
caller (`BusRelation`: parent, child, peer), which decides what may be done.

**Invariant.** Senders name an address and helm resolves it; no sender holds a
handle to another session. Nothing more is exposed today: there is no address
for a role, a group or the user.

## 5. Kind: a session's kind decides its lifecycle

`SessionKind` (`src/host/kinds.ts`): `code`, `notes`, `question`. A session
takes its repository's kind; the agent may set it once, early, and the user at
any time, each as a `helm.kind` event.

**Invariant.** Lifecycle (worktree, pull request, CI, the archive rule) hangs
off kind, never off an assumption that the work is code.

**How well the code keeps it.** By exception, not by construction. There is no
map from kind to lifecycle: code is the default path, and `#noCode()`,
`#notes()` and `#question()` (`src/host/host.ts`) opt the others out at about a
dozen places (the phase chip, the lifecycle watch, the landing notice, Answers,
the archive offer, the instructions), as do `src/host/idle-sweep.ts` and the
page. A new kind would have to find each of them. Places that assume code
without asking the kind:

- `src/host/archive-gate.ts`: the rule for asking to be archived is about pull
  requests and CI whatever the kind. It is harmless only because a session with
  no pull request passes it.
- The bus's standing instructions (`src/host/bus.ts`) give every session the
  pull request and CI rule; notes and question sessions get a paragraph added,
  not a different text.
- Whether a session starts in a new worktree follows its repository
  (`set-repo-worktree`, `repos` in config), not its kind.
- Spare-quota runs: a `build` dream ends in a pull request
  (`docs/spare-quota.md`).

## Held, and what would reopen them

Each of these was considered and left out. The condition that reopens it:

- **Named roles as addresses.** When something must be reachable while no
  session for it is alive. This is the bar `docs/intentions.md` already sets for
  a record above sessions.
- **Schedules.** When a project has no human trigger and a session parking
  itself again (`park_until` on a time) proves too costly.
- **Comments anchored to a text range, jobs that outlive the agent's process.**
  Each when a second use appears.

Done since: **video in pages**, when a production needed takes compared and a
cut reviewed. A panel's page shows media files of its session's by path
(`helm.media()`, `<helm-media>`), served in ranges under a capability minted for
that panel (`docs/agent-panels.md`, step 6). It covers **comments at a
timecode** with no primitive of their own: a player beside a note, sent
together.

Done since: **a project home page**, when a long-running project with one lead
session needed a place to be seen whole. It is not a record above sessions, and
helm learned no noun for it: it is one of a session's open panels, marked as the
home of the repository the session works in (`open_panel` with `home: true`),
which the page lists at that repository's place in the sidebar. What it shows is
the agent's own HTML, drawn from the project's files by the agent; helm keeps
the last page and data pushed and when, and nothing of what they mean
(`docs/agent-panels.md`, step 8).

**The rule the design kept.** helm does not learn a project's nouns. A project's
own records live as files in its repository. No plugins, no record store, no
project-defined card kinds.
