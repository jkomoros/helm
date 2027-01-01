# The agent bus

## Why

helm exists to run many agents at once, with a lead agent running the others.
Until now delegation was each Claude session's private business: the model's
built-in Agent tool started sub-agents inside the provider process. helm could
not see them as sessions, the human could not message or stop one, they were
lost with their parent, and nothing but Claude could be one.

The bus makes a sub-agent a real helm session. One session spawns another,
messages it, waits for it and stops it through helm, so every agent has its own
event log, its own row in the sidebar and its own composer, and the same
primitives will serve a session of any provider.

Any session can also find and reach any other, not only the one that started it
and the ones it started: see "Reaching any session".

Revisit this design when Codex sessions join the bus (the tool transport below),
when the user wants a session nobody else may reach, or when the limits prove
too tight for real swarms.

## Primitives

Fifteen tools, offered to every Claude session by an in-process MCP server named
`helm` (`mcp__helm__<name>` to Claude):

| Tool                     | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `spawn_session`          | Starts a child: `prompt`, optional `cwd`, `provider`, `model`, `name`, `relay`, `quote`, `reviews` (a mark's label), `topLevel`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `send_message`           | Sends text to the parent (`to: "parent"`), a child or any other session, with `relay`/`quote`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `owner_messages`         | Lists what the user typed to the caller, or had relayed to it, each with its reference.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `list_sessions`          | The caller, its parent and its children; with `scope: "all"`, every other session too.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `helm_status`            | Read-only: where helm's own updates stand, as the page's banner shows them (running commit, offer, acceptance, drain, quiet). `src/host/helm-status.ts`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `read_session`           | Any session's status and recent transcript, with what the user typed there stamped as theirs under a mark made for that read.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `find_archived_sessions` | Searches the sessions the user archived, which no listing shows.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `revive_session`         | Brings an archived session back, for a `reason` the user is shown.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `wait_for_session`       | Blocks until a child's turn ends; returns its final message.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `stop_session`           | Interrupts a child's turn, unless the user started that turn.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `request_archive`        | Asks for the caller to be archived, with a one-line `reason`. See below.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `park_until`             | Parks the caller until a condition holds (time, session, user, ci-green, pr, landed); helm wakes it. See docs/self-park.md.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `park_until_command`     | `park_until` with a shell command among the conditions; asks permission.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `wait_for_green`         | Shorthand for `park_until` with one `ci-green` condition (`repo`, default its own). Says at once if green. See docs/self-park.md.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `archive_child`          | Archives a child that is done and clean, for the user. See below.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `mark_message`           | Marks the caller's final message of this turn, once it ends, with a `label` (`pitch`, `plan`, `report`, …; never `done-when`). See `docs/overview.md`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `mark_progress`          | Says which list items of the caller's current mark of `label` are `done` and `doing` (numbers, 1.. in document order); `note` is one line. Refused without a settled mark, or out of range. See `docs/overview.md`.                                                                                                                                                                                                                                                                                                                                                                                                             |
| `note_assumption`        | Records a judgement call of the caller's, `text` (one sentence), optionally `replaces` an earlier one; the user locks or rejects it. See `docs/overview.md`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `set_goal`               | Sets the caller's goal, `text` (one to three sentences, at most 500 characters): what must be true before the session is done. Set early, update when the scope changes, not for progress. See `docs/overview.md`.                                                                                                                                                                                                                                                                                                                                                                                                              |
| `rename_session`         | Renames the caller's own session to `title` (at most 60 characters), for a `reason` the user is shown; refused once the user named it, or within an hour.                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `suggest_model`          | Suggests a model for the caller, `model` (an id helm offers its provider, or that model's label or full id) and a one-line `reason`: the user's card says Switch or Keep, and either is given to the agent as the user's words. An unoffered model is refused with the offered ones.                                                                                                                                                                                                                                                                                                                                            |
| `propose_config_change`  | Proposes edits to `helm.config.json`: `edits` (`{path, value}` or `{path, remove: true}`, paths by dots with brackets for indexes and quoted keys) and a one-line `reason`. Refused if malformed, changing nothing, or leaving a config helm would not start on. The card shows the reason, a before/after of the changed keys and a warning for keys that loosen access; **Apply** backs the file up into `<dataDir>/config-backups/`, writes it atomically, tells the agent "Applied", and restarts helm once no session is mid-turn (or now); **Decline** tells it no. Agents never edit the file or hand the user a script. |
| `set_kind`               | Sets the caller's own session's kind (code, notes or question; README, "Three kinds of session"), once, in its first three turns; refused once the user chose it.                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

Sessions are named by helm session ids. To any session, every other is one of
three things: its **parent**, its **child**, or a **peer** (a sibling, a session
of another family, anything else). Parent and child are the near relations, and
most of this document is about them. What a peer may do is less, and is set out
in "Reaching any session".

Delivery:

- A message to a session that is working is queued by the provider and reaches
  the running turn. A message to an idle session starts a turn. A parent's
  message does not cut into a turn the user started in the child: it is held
  until that turn ends.
- When a child's turn ends, its final message is delivered to the parent as a
  report, which wakes the parent the same way. If the parent is blocked in
  `wait_for_session` on that child, the report is the tool's result instead, so
  it arrives once. A wait also takes, as its result, every report of that
  child's that was made and not yet given (held while the family is parked, or
  whose delivery failed), oldest first, and each is then never given as a
  message. A report of the child's being given as a message at that moment is
  waited for first, within the same time limit, so reports reach the agent in
  the order they were made: if it arrives, the wait goes on as above; if its
  delivery fails, the wait takes it; if the time runs out, the wait takes and
  makes nothing, says the report is on its way, and any newer report follows it
  as a message. If the caller's own turn ends meanwhile, the wait takes nothing,
  since nothing would read its result. A wait on a child whose reports the
  parent has all had says so and does not repeat them. A report taken by a wait
  does not count as bus input that drove the parent's turn: a turn the user
  started in the parent stays the user's, and is not reported further up.
- A turn that only the human drove (the human typed to the child, and nothing
  came over the bus since the last report) is not reported: talking to a child
  directly does not wake its parent. The exception is a child whose last report
  said its turn was cut short: the parent then hears how the human's turn came
  out, or it would be left holding a failure for work that was since finished.
- A turn helm stopped because the user stopped or archived the session above is
  not reported either.

## Durability

Every bus message is two events, written in one transaction: `helm.bus.sent` in
the sender's log and `helm.bus.received` in the receiver's, sharing a
`messageId`. Each has its log's own sequence number. The parent link is a column
on the session (`parent_id`).

Delivery is a ledger in the log, and nothing about it lives only in memory:

- `helm.bus.delivered {messageId}` is appended to the receiver's log once its
  provider has taken the message. A received message with no such event beside
  it is still owed, and is given, oldest first, whenever the receiver can take
  it: when it is sent, when the receiver's turn or error ends, when the session
  or one above it is unarchived, when the user refills the family's budget, and
  at start. A delivery that fails (the provider cannot resume) is therefore
  tried again, and a message to a session under an archived one waits for the
  unarchiving.
- `helm.bus.turn` is appended to a child's log at each turn end, saying which
  turn end it settles, what drove the turn (bus input, the user, or both) and
  whether a report was sent. A turn end with no such event after it is settled
  at start, so a child that finished just as helm died still reports, once, and
  a restart reports nothing twice.
- Messages still owed are given at every start, also the deploy preflight's
  trial start that resumes no interrupted turn.
- **One function gives.** `Bus.#give` in `src/host/bus.ts` is the only place a
  row of the ledger becomes an agent's input: the brief a child starts on, a
  message or report given as it arrives or later, and one given again after a
  restart. `Bus.#held` beside it is the only list of reasons to hold one (the
  receiver or one above it is archived, the user is driving its turn, it is
  wider than the sender, the sender is under `plan`, the family is parked, a
  peer's message waits for the user's yes). A held message stays in the ledger
  and those after it wait behind it, except behind a peer's message held for a
  reason of its own. The host starts a spawned child and resumes an interrupted
  one by calling `bus.give`, and builds no bus input of its own.
- A message whose turn was cut off by a restart is given again as its sender's,
  with the origin it was received with, never as the user's. What helm had
  written itself (a failed deploy's output) is repeated as helm's, apart from
  anything the user typed.
- An orchestrator is never archived now, but one archived before that rule may
  have left live sessions under it. The orchestrator in use adopts them
  (`Bus.adopt`), at each start and whenever an orchestrator is made or
  unarchived: each becomes its child, `helm.bus.adopted` in both logs keeps the
  parent it had, a wait the archived one had on it ends, and a report it still
  owes goes to the heir. This runs before interrupted turns are resumed.
- A child that is archived, or under an archived session, is not picked up again
  at start: its log says so. A family that was parked when helm stopped does
  resume the turns it was in, which were already spent from its budget; it
  starts no new ones.
- A report read as the result of `wait_for_session` is marked delivered like one
  sent as a message, so it is spent from the family's budget the same, and its
  `helm.bus.delivered` says `via: "wait"`, which `helm.bus.received` it took,
  and the tool-use id of the wait call (found in the caller's log, where Claude
  logs a call before running it; none if more than one unanswered wait on that
  child could be it). A report a wait took or made counts as read only once the
  provider has logged that call's own tool result. Any other taken by an earlier
  process, whatever its age, is given again as a message, once, and a plain
  `helm.bus.delivered` after the take records that: helm may have stopped before
  the agent read it (`Bus.#unread`, read from the whole log whenever a session
  is given anything). What a wait takes or repeats is read from the same ledger
  (the parent's owed `helm.bus.received` reports from that child, and whether
  any `helm.bus.turn` of the child's names a report), so it holds across a
  restart. Only a delivery in flight is kept in memory, and none outlives the
  process. `Bus.give` checks, as it reaches each message, that it is still owed,
  unless the session had it before the call began and it is given again on
  purpose: a wait may take one while an earlier one is being given.

## Reaching any session

Work in one session often turns on another: it wrote the code this one calls, it
is changing the same file, it knows what was decided. Before, the only road
between two such sessions was the user, or a lead that started both. Now any
session can find any other and ask.

**Near is easy, far is possible.** The two kinds of reach are kept apart on
purpose, so that reaching across is a deliberate act and the family stays the
unit of work:

|              | Parent and child                               | Peer                                             |
| ------------ | ---------------------------------------------- | ------------------------------------------------ |
| Found by     | `list_sessions`, as it always answered         | `list_sessions` with `scope: "all"` or `query`   |
| Named by     | `"parent"`, or a child's id                    | Its id                                           |
| A message is | A parent's direction; a child's word upward    | A request, which the receiver may decline        |
| Answered by  | The child's report, with no call of its        | Only a `send_message` the receiver chooses       |
| Waited on    | `wait_for_session` on a child                  | Never: the answer starts a turn when it comes    |
| Stopped      | `stop_session` on a child                      | Never                                            |
| Width        | A child is never wider; a wider one is refused | A wider receiver takes it only on the user's yes |
| Reported     | The turn it drove is reported to the parent    | The turn it drove is reported to nobody          |

**Discovery.** `list_sessions` with no argument answers as before and adds one
line saying how many other sessions there are. With `scope: "all"` it lists,
most lately active first, every session that is not archived, not under an
archived one, and not a call helm made for its claims: title, id, status, mode,
provider, directory, who started it, whether it is a sibling or in the caller's
family, whether a message to it would wait on the user, and whether it can
answer. `query` narrows the list by title, directory, repository or id.
`read_session` takes any session's id, so a session can read what another has
been doing before it asks. A read shows what its agent said, and what the user
typed there stamped as theirs ("What a read shows of the user's words", below).

**No retelling.** The user works in children directly as well as through their
parent, and status or a question told in two places is noise. So for each child,
`list_sessions` (on the child's line) and `read_session` (under its header) say
when the user last spoke to it directly and whether that was after the caller's
last message to it: "the user last spoke to this child 4 min ago, after your
last message: the user is working there". It is read from the child's log alone,
nothing stored: the newest `helm.prompt` the user typed, or helm's note of the
user's approval there, against the newest message of the caller's the child was
given (`helm.bus.delivered`): one held because the user is driving there has not
reached it, and does not count. The system prompt (and the orchestrator's) tells
the parent: the Overview already shows each child's status and report, so do not
retell them; speak only when the overall position changes (a pitch, plan or
report, marked; a decision needed; a judgement across children); leave a child
the user has spoken to since alone, and ask the user in its own session to have
it back; and never re-ask a child's question, which is a held act in the child
that the Overview's Needs you lists. These are conventions the agent is asked to
keep; nothing holds a message for them.

**The archive has a door of its own.** The user put archived sessions away, so
they are in neither listing, and no listing counts them. But an old session may
hold what is needed now, and each step toward one is a separate, deliberate act:

1. `find_archived_sessions` searches them, by `query` or the most lately active,
   and names at most twenty. It is its own tool so that looking in the archive
   is something an agent sets out to do, never something a listing hands it.
2. `read_session` reads one. An archived session, or one under it, takes no
   message.
3. `revive_session` brings one back, with a `reason` the caller must give.
   Archiving was the user's act and this undoes it, so the tool says to use it
   only when reading is not enough, and helm writes `helm.bus.revived` to the
   revived session's log: which session did it and why, shown to the user on
   that page. It is refused to a session in or under `plan`, to one that is
   archived or under an archived session, and where the archived session is
   wider than the caller (only the user brings that one back). It names the
   session that was archived, not one put away beneath it. It starts nothing:
   what the session was owed while away is given, as when the user unarchives
   one, and from there it is a session like any other, reached as a peer or a
   child by the rules above.

**A session the user keeps private.** "Keep private" on a session's row (the
`set-private` command, the user's alone; `private` on the session, and
`helm.private` in its log) takes it, and everything it started, out of other
sessions' reach: it is in no listing, the archive's neither, and `read_session`,
`send_message` and `revive_session` answer for it exactly as for an id that does
not exist, so no tool tells that it is there. Its own family is untouched: its
parent, its children and the sessions under it reach it and one another as
before. It can still ask other sessions, and a session it has sent a message to
can answer it by `send_message`, and still cannot read it. A sender's id is in
the envelope it sends, so a private session that writes to another has told that
one it exists.

**A peer's message is a request.** The envelope's first line says the sender is
neither the receiver's parent nor its child, that the receiver does not work for
it, and how to answer (`send_message` to its id), since nothing the receiver
writes in its turn reaches the sender. The system prompt says the same of both
ends. The log records what each end was to the other (`relation` on
`helm.bus.sent` and `helm.bus.received`).

**What changes for the receiver's family.** A turn a peer alone drove in a child
is not its parent's work: it is not reported, or every word between two siblings
would cost their lead a turn (`helm.bus.delivered` carries `peer: true`, and
`helm.bus.turn` says a peer drove it). A turn the parent's message drove is
reported as ever, whatever a peer added to it.

**The width rule, kept.** "Never directed by a narrower one" is the rule that
keeps a session in `plan`, or in a sandbox, from getting done by another what it
may not do itself. Across families it matters more, not less: without it one
session that read a poisoned page could ask any session in helm to act. But a
refusal would break the promise that any session can reach any other, and the
user is the one who can tell a fair question from an escalation. So:

- A peer's message to a session that is **no wider** than its sender (the
  narrowest mode in the sender's line, and sandboxed if any session in that line
  is) is given at once.
- To a **wider** one it is recorded and held, and helm appends `helm.bus.vet` to
  the receiver's log: a card on its page, under the message, with the two modes
  and two buttons. `vet-bus-message` from the web half, the user's alone, writes
  `helm.bus.vetted`. Allowed, the message is given like any other. Discarded, it
  is never given, to a restarted session neither, and it is left out of the
  record a session is handed when it moves to another provider.
- While it waits, the receiver's row in the sidebar is among those that need the
  user ("pass on a message?"), and it counts in the tab's number, as a held act
  does (`busVets` on the session's record).
- A sender whose message is discarded is told, in helm's words and through the
  ledger (a `helm.bus.received` of type `declined`, which no agent wrote), with
  the start of its own message, so that it neither waits for an answer nor asks
  again. That word spends a turn like any other.
- One session may have one message waiting on the user for any one receiver. A
  second is refused, so a session cannot fill another's page with cards.

**Other holds.** A peer's message does not cut into a turn the user started in
the receiver; it is given when that turn ends, as a parent's is. Both of these
holds are the message's own: unlike every other hold, they keep nothing behind
them waiting, so a stranger's held message cannot stop a child's report from
reaching its parent. An archived session, and one under an archived session,
takes no peer's message.

**A session the user took over** stays closed to the session it was taken from:
that session's `send_message` to it is refused, as before. The user took it to
direct it themselves, and the peer road does not undo that. Everyone else may
reach it, and it may reach its old parent.

**Budget.** See Limits: a message outside the sender's family spends a turn of
the sender's family as it is sent, beside the one its delivery spends of the
receiver's.

**What this leans on.** Equal modes are not equal reach: a session in Accept
edits in one repository can ask one in Accept edits in another to edit there,
which it could not do unasked itself. The envelope and the receiver's own
judgement are the defence there, as they are for a child's report to its parent;
every act is still gated by the receiver's own mode.

## Authority

A bus message is context from a peer, never the human's word, with one exception
helm itself makes: see "The user's words, relayed" below.

- **One origin field.** Every input event carries `native.origin`:
  `{kind: "human", issuedBy}`, `{kind: "relay", of, from, messageId, via}`,
  `{kind: "bus", from, messageId}`, `{kind: "system", reason}` or
  `{kind: "external", token, name}`. `helm.prompt` is the human's, helm's own
  and an outside program's input; bus traffic has its own kinds and is never a
  `helm.prompt`. A steer is exactly `kind === "helm.prompt"` with a human origin
  (or no origin, for logs written before this field). Only a command from the
  web half, whose `issuedBy` is the authenticated user (their Tailscale login,
  or `local` for the page on this Mac), can produce one. A relay is that same
  steer seen from another session, named by `of`: it is never a second steer.
- **An outside program is not the user.** A command sent through `/api/v1` with
  a scoped token is issued by `token:<id>`, and `fromHuman` never passes it
  (`docs/api-tokens.md`). Its prompt is logged `external`, with helm's line
  before it telling the agent whose words they are; `owner_messages` does not
  offer it, it cannot be relayed as the user's words, it is not the user
  speaking to a child, and it never gives a family its unattended turns back.
- **To the provider**, only what the user typed to this session is stamped
  `origin: {kind: "human"}`. A bus message, also one carrying the user's words,
  is a `peer`'s. What helm writes itself (the note after a restart, a failed
  deploy's check output, a promoted sub-agent's notice) comes from a channel
  named `helm`, and so does an outside program's prompt, under helm's line
  naming its token. A failed check's output is also fenced line by line as a
  program's output, to be read as data.
- **Permissions.** No bus tool answers a held act, changes a mode or trusts a
  directory. A held act is released only by `answer-held-act` from the web half;
  a child's permission requests are held acts like any other and go to the
  human.
- **A child costs no more than its parent unless the user says yes.** It runs on
  the parent's model unless the parent names another. One that costs more to run
  (or may) makes the child a proposal, held for the user's yes like one in
  another repository below (`#childModel` in `host.ts`, `costlier` on the
  brief's `proposal`): the card names the model and the parent's, and the user's
  words the agent passed with `relay`. An agent spends the user's quota and may
  not choose to spend it faster, but when the user asked for a model ("start a
  Fable session for this"), refusing only made the agent fall back to its own
  model silently. Cost is read from the model family's name (haiku, sonnet,
  opus, then fable), since no provider reports it; where the parent's model has
  no such name the choice stands. A session's model is kept as the provider
  reports it, so helm finds the offered id that stands for it. The user can
  still change a child's model. spawn_session's result names the model the
  session got, so the agent can check it against what was asked.
- **A top-level session is only proposed.** `topLevel: true` asks for a session
  of the user's own rather than a child, for when the user asks an agent to
  "start a new session". It is made as a held child (so the limits count it as
  the caller's spawn, and an approved plan starts it like any proposal), and the
  user's Start it releases it (`release` in `bus.ts`): its parent is cleared and
  a `helm.promoted` with `proposed: true` records where it came from, which the
  family strip shows as "started from". Its brief then says it reports to
  nobody, and the proposer is never told of its turns.
- **A child is never wider than its parent.** It runs on its provider's least
  used everyday profile (never a reserve one, even under a parent on one: the
  user allowed the reserve for the parent alone), and takes the parent's
  permission mode and sandbox setting as they are at the spawn; the tool has no
  parameter for any of them. A session loads the settings, hooks and MCP servers
  of the directory it starts in, so a child starts only where a session of the
  repository already may: the parent's own directory, the repository's root, or
  the root of a linked worktree that the repository listed when the user started
  the family. helm records that list in the root session's log
  (`helm.bus.family`) at its start and reads the record, not the repository, at
  each spawn: a worktree an agent made since, with whatever settings and hooks
  it wrote there, is refused, and a family with no record starts in no worktree.
  A directory beneath one of these is refused. This is not caution for its own
  sake: checked live, a session started in `repo/sub` ran the hook in
  `repo/sub/.claude/settings.json` and not the one in
  `repo/.claude/settings.json`, so any subdirectory an agent can write is a
  settings root of its own. Or, with `worktree` (a new branch name), a new
  linked worktree that helm itself makes of that directory's repository, from
  the commit its primary checkout has checked out: what is in it is what is
  committed there, no wider than the root. helm's own live checkout is never a
  child's directory (the orchestrator's children each get a worktree this way).
  With the sandbox on, only the parent's own directory, and no new worktree. A
  spawn never trusts a new directory. What this still leans on: the settings
  files of the directories that are allowed (the parent's own, the root, an old
  worktree) are ones an agent could rewrite before it spawns, and it is Claude
  Code's own guard on its settings files, not helm, that stands in the way of
  that.
- **A session in another repository is only proposed.** A `cwd` outside the
  parent's repository makes the child, unstarted, with its brief held
  (`proposed` on the `helm.bus.received`, the directory of any held proposal,
  with `proposal` saying why: `outside`, `costlier`, `topLevel`; a brief from
  before `proposal` was outside); helm asks the user once (`helm.bus.vet`),
  whose Start it is also their trust of that directory. To start sessions as
  part of a pitch or plan, the agent proposes them before it marks it, in the
  same turn. When an agent's pitch or plan settles, helm copies onto the mark
  every proposal of the agent's still held (`MarkEvent.proposals`: child,
  brief's message id, title, directory, brief), not one on a paused account,
  which keeps its own card. The card lists them, each brief collapsed, with one
  note of what approving trusts. The user's Approve of that mark answers yes to
  exactly the listed ones still held, as their own Start it would; a push back
  answers no. Nothing proposed after the mark settled is on it, so it waits on
  its own card. While the mark waits on the user, the listed proposals' own
  cards are not in Needs you; once it no longer does (decided, answered in
  words, dismissed), any still held show again.
- **How wide a session is.** Each provider's modes carry a width on one scale
  (`PROVIDERS` in `providers.ts`): 0 reads only, 1 asks before edits and
  commands, 2 edits unasked, 3 runs what is judged or confined to be routine
  unasked, 4 asks for nothing. `modeWidth(provider, mode)` in `bus.ts` is the
  one reading of it; a mode it does not know counts as the widest, and helm logs
  it once. A session is _confined_ when helm's sandbox switch is on for it, or
  its provider runs the mode's commands in a sandbox of its own (Codex's
  `read-only` and `auto`). One session is wider than another when its mode is
  wider, or when it is unconfined above width 0 while the other is confined
  (`wider` in `bus.ts`). Every mode above 0 runs some commands unasked: the
  user's allow rules do, Claude's `acceptEdits` approves common file commands
  (`mkdir`, `mv`, `cp`, `rm`, `sed`) of its own, and Antigravity's
  `accept-edits` and `default` run commands the user saved approvals for.
  Unconfined, those run outside the sandbox the other session has.
- **Sandbox across providers.** A session under a confined one is sandboxed
  wherever its provider has helm's switch: at a spawn, at a move, and when a
  session above it becomes confined (a root moved back to Claude with the
  default sandbox, or moved to Codex's `auto`). A session whose sandbox is
  turned on that way is stopped and its process closed, since a sandbox is set
  as the process starts; it keeps its mode. Claude's `plan` is sandboxed too,
  since allow rules may run commands there. helm records the whole family's new
  modes and sandboxes before it awaits anything, then brings each agent to its
  record in its own command queue, side by side: a prompt or bus message that
  reaches a descendant meanwhile starts it as now recorded, and one already on
  its way is closed after it. The user's command is done once the record is; it
  does not wait on a descendant's queue. A spawn's first message goes through
  the child's queue too, so a narrowing during the start reaches the agent once
  it is up; and a move reads the mode and sandbox it writes from the record and
  the lineage as they are when it writes them.
- **Sandboxed commands that still ask.** Claude Code lets a command through
  unasked for running in its sandbox (`autoAllowBashIfSandboxed`). For a session
  sandboxed under a confined one, in `plan` or `default`, helm turns that off,
  per session (`sandboxAsks`): a sandboxed command there could otherwise do more
  than a confined session above it that only reads. A narrowing that leaves a
  session so is applied by closing its process, since the setting is fixed as
  the process starts. Whether sandboxed `plan` lets commands through at all is
  not yet checked live; this is the default until it is, and the user's to
  change. Where the provider has no switch, helm cannot keep the sandbox and
  cannot see whether the provider's own settings confine it, so the session is
  held to a mode that is confined or that only reads: a child of a sandboxed
  parent moved to Antigravity lands in `plan`, while one moved to Codex keeps
  `auto`. Refusing the move was the other choice; it would leave the user no way
  to try another provider on a sandboxed family, and narrowing gets the same
  guarantee. Past this, the provider's own permission system is the enforcement,
  as for every session: helm only chooses the mode and the switch. The user can
  widen the child afterwards, as any session; then its parent may no longer
  direct it.
- **And never directed by a narrower one.** `send_message` to a child is refused
  while the child is wider than the sender. When the user narrows a session's
  mode, or moves it to another provider, helm narrows every descendant now wider
  than something above it, each to the widest mode its own provider offers that
  is not, and the log says it followed. A descendant whose agent cannot be
  narrowed as it runs, or whose provider offers no mode narrow enough, is
  stopped and its process closed, so its next turn starts in the narrow mode. A
  spawn that was in flight during the narrowing takes the narrowest mode above
  it when the session is made. A message held for a child is checked for width
  again when it is given, at a restart too, and stays held while the child is
  wider than its sender or anything above the sender is in `plan` mode. A child
  the user moves to another provider is held to the widest mode offered there
  that is no wider than anything above it, by the rule above. While a session,
  or anything above it, is in `plan` mode it spawns nothing and sends its
  children nothing; it can still report to its parent and stop a child. Messages
  upward are not checked for width: a child reporting to a narrower parent is
  ordinary.
- **A family stops with its head.** When the user stops a session's turn, or
  archives it, or a parent calls `stop_session`, helm stops the turns of
  everything that session started, also a descendant only listening on a
  background task of its own, and those turns report nothing. An archived child
  is stopped itself. The silence covers the stopped turn only: once a later
  message or the user starts the session again, it reports as usual, whether or
  not the provider ever confirmed the stop. `stop_session` on a child whose own
  turn is over still stops what that child started. A spawn that was in flight
  when its parent's family was stopped, archived or put in `plan` mode is
  refused as the session would be made, and makes none. A session that is
  archived, or under an archived one, spawns and sends nothing, and messages to
  it are held.
- The remaining risk is persuasion: a child's report is text its parent reads,
  and the parent may hold wider reach than the child (after the human widened
  it). The envelope is the defence; the limits below bound the damage.

## The user's words, relayed

The lead often has to pass on what the user said: "The user wants the tests
green before anything lands". Retyped by the lead, that is the lead's claim
about the user, and a child cannot tell a faithful quote from an invented one.
So the bus has two integrity levels, and helm, never the sending agent, says
which a piece of text is at:

1. **Peer content**: what an agent wrote. Context to weigh, as above.
2. **Verified words of the user**: text helm copied out of its own log.

An agent relays by reference, not by retyping. `owner_messages` lists what the
user typed to the caller (and what was relayed to it), each with a reference
`<sessionId>#<seq>` naming one `helm.prompt` event. `send_message` and
`spawn_session` take that as `relay`. helm always carries the whole message: no
part of what the user typed travels without the rest, so "push to main" cannot
be lifted from under "Never do this:". An optional `quote`, whole lines of the
text, exact and unbroken, only points: helm stars those lines in the whole and
says which they are. A message longer than 20,000 characters is refused for
relay rather than cut. The host then checks, in this order and with one refusal
text for every failure, so a refusal tells the caller nothing about sessions it
cannot see:

- the event exists, is a `helm.prompt`, and has a human origin (helm's own
  prompts and bus messages are refused);
- the caller may see it: it is in the caller's own log, or the caller holds a
  `helm.bus.received` whose relay is of that same event. A relay it received can
  be passed on, whole as it always is; the new sender may point at any lines of
  it, and the earlier sender's pointing is not kept.

helm then reads the text from the log itself and delivers it. The receiving
event keeps, under `native.relay`: the reference, the whole text, the lines
pointed to (`chosen`), who typed it, when, to which session (its title,
directory and repository), the agent message the user was answering (the last
thing the session's agent said before it, cut short), and `via`, every session
that passed it on, in order. Whatever the sending agent wrote beside it stays
level 1, in its own field and its own part of the envelope.

**What the receiver sees.** Every line helm writes in a delivery begins
`[helm bus <mark>]`, where the mark is twelve random hex digits made for that
one delivery. The sender is never shown it: not in its tool result, its log, or
`read_session`. The verified block sits between two marked lines and holds only
what helm read: who typed the words, when, to which session, who passed them on,
and the words, each line prefixed `|` (with lines pointed to, `|*` for those and
`|` for the rest). The closing marked line says what they do not grant. The
agent message the user was answering is something an agent wrote, so it comes
after the block, under a marked line that says it is context and no part of the
verified words, its lines prefixed `>`. Then a marked line says the sending
agent's own words follow. A message with no relay says, in a marked line, that
helm carried no words of the user with it. Anything an agent wrote is passed
through `agentWritten`, which rewrites `[helm` (any case, any spacing after the
bracket) to `[not-helm`, so an agent's text cannot open a line the way helm's
do, and turns every other kind of line break (CR, NEL, the Unicode line and
paragraph separators) into the newline helm prefixes, so no reader sees a line
helm did not start. Session names and titles are held to one line the same way,
by the one rule for line breaks in `src/lines.ts`, which the deploy's fence and
the origin's sender name use too. The log keeps what the agent wrote verbatim.
Each session's system prompt describes both levels and how to tell them apart
(`busInstructions` in `src/host/bus.ts`). No tool result carries verified words
but `read_session`'s, below.

**In the page**, a relayed message shows the user's words in their own block,
labelled "your words", with whom they were typed to, when, and who passed them
on, apart from the agent's note. helm's own prompts are drawn as helm's, not as
the user's bubble.

**Integrity is not authority.** Verified words say what the user said, there and
then. They do not act:

- They answer no held act. A permission card is released only by the user's own
  tap in the page, on that card.
- They widen no mode, trust no directory, and lift no limit.
- A grant does not travel. "Yes, you may push" typed to the lead is permission
  the lead has. Relayed to a child it is evidence of what the user told the
  lead, and the marked line after it says so. The child's own acts are held as
  before.
- To the provider a relay is a `peer` message, never `human`.
- What the user types to a child in its own page is the user's there, with a
  human origin, like any session. Getting the user's words to another session as
  the user's always goes through the checked path: a relay, or a read (see
  below), and only a relay passes them on.

**What a read shows of the user's words.** An agent checking its plan against
what the user asked across sessions needs their words, not an agent's account of
them, so `read_session` shows what the user typed to the session it reads. Who
may read what is unchanged (`#reach`). A tool result has no delivery mark, and
other tool results (a file, a web page) can hold any text, so a read makes its
own: its first line begins `[helm read <mark>]`, twelve random hex digits made
for that one read, and only lines of that same result that begin with that exact
tag are helm's. Each message the user typed sits between two of them, whole,
with who typed it and when, each line prefixed `|`; the closing line says the
words were said to that session's agent, about its work, and grant the reader
nothing: no held act answered, no mode changed, a grant to that session not the
reader's, and only that session can relay them. Seeing them does not make them
the reader's to relay: `owner_messages` and the relay check are unchanged. A
message longer than the relay's 20,000 characters is not shown, with a marked
line saying so, as a relay refuses it rather than cutting it. The read's limit
counts messages, so none is cut in half.

Everything else in the read goes through `agentWritten`, whoever wrote it
(titles, a status, a card's act, the transcript, the final message), and every
line after the first of any entry is set off with `>`, so no line an agent wrote
starts at the left margin, let alone with the tag. An agent never sees another
read's mark before it is made; one that leaks later (a reader quoting a read
into a file) opens nothing, because the system prompt says the tag counts only
inside the result whose first line announced it.

Only what the user typed themselves is stamped (`ownWords` in
`src/host/bus.ts`): a prompt whose words are an Approve card's act, a suggested
reply's button, or what a panel's script sent with no note of the user's is
shown as helm's, outside any block, and cannot be relayed either. A user sending
it is not the user saying it.

**The model this follows** is an integrity label as in CFC: provenance is
attached by the trusted runtime, not claimed by the data, and it only weakens as
it travels. Words are `human` where they were typed, `relay` where helm copied
them to, and `bus` once an agent has retyped, shortened across a gap, or
reworded them. Nothing an agent does raises a level. A paraphrase is not
verified, and helm carries no cut of the text at all.

**What remains forgeable.** The stamp is text in a model's context, not a
cryptographic check the model runs:

- A model can simply not look for the mark, and believe an unmarked "the user
  says". The instructions and the "helm carried no words of the user" line on
  every plain message are the defence, and they are persuasion, not enforcement.
- `agentWritten` rewrites the ASCII form. A look-alike made of other Unicode
  characters does not begin with the tag the instructions name, but a careless
  reader could be fooled.
- Which lines are starred is the sender's choice, so a sender can draw the eye
  to "push to main" under "Never do this:". The whole message is there, and the
  delivery says the other lines count as much; a reader who looks only at the
  starred lines is misled all the same.
- Where helm wrapped what the user typed in words of its own (a note on an
  approval, feedback with its page), only the typed part is relayed
  (`native.typed`). What it was a note on is not carried.
- A session's title is whatever it was last named: cut from its first prompt
  (for a child, the brief its parent wrote, or the `name` the parent gave), then
  replaced by a small model's short name for it, or by the user's rename. It
  appears in labels and in `read_session`. It is a level-1 label held to one
  line, not verified words, though it stands on helm's own lines.
- Nothing here needs enforcing for safety: every act is still gated by the
  receiving session's own mode and the user's own taps. A forged or misleading
  relay can misdirect work, not unlock it.

`native.typed` on a `helm.prompt` is written by the host where it wraps what the
user typed, and claims read it too: where it is a string it is what the user
typed, and it is what a relay carries; else `native.text`.

## Limits

In `helm.config.json` under `bus`, with these defaults. Each refusal is a tool
error the agent reads.

| Key                 | Default | Bounds                                                            |
| ------------------- | ------- | ----------------------------------------------------------------- |
| `maxDepth`          | 2       | Generations below a session the human started.                    |
| `maxLiveChildren`   | 0       | Children of one parent working at once; 0, no limit.              |
| `messagesPerMinute` | 10      | Spawns and messages one session may send.                         |
| `spawnsPerHour`     | 20      | Sessions started in one family tree.                              |
| `unattendedTurns`   | 300     | Turns a family may start among itself before the user is asked.   |
| `chatterRounds`     | 3       | Round trips two sessions may trade with no work; 0 turns it off.  |
| `askGate`           | true    | A decision asked in prose is sent back once for a card (asks.md). |
| `burn*`             |         | The burn watch's thresholds: see below.                           |
| `nativeSubagents`   | true    | Whether the provider's built-in sub-agents stay.                  |
| `enabled`           | true    | Off: no bus tools, built-in sub-agents stay.                      |

The rates alone would let a parent and child thank each other all night. Three
things stop that, in order.

**Instructions.** `busInstructions` has a section "Ending well": do not answer a
report or message that needs nothing, wake an idle session only with work or a
decision for it, and do not start a child a third time at what it failed twice.

**The chatter rule.** Every round of a loop needs some agent's `send_message`
(reports are automatic, but a report only answers a turn the bus started), so
the send is where helm checks. Between two sessions, of any relation (a parent
and its child, or two peers), `send_message` is refused once the last
`chatterRounds` messages each side was given from the other each found it doing
no work before it next wrote back (or, for the caller, before now): with the
default 3, six messages traded with no work, so the seventh is refused. Work is
any tool call in the receiver's log other than helm's own talk among sessions
(`mcp__helm__*`, or `helm.*` as Codex names an MCP tool); `run_on_machine` is
work. The user typing to either session clears the count, since the walk over
that session's log stops at a `helm.prompt` the user typed. Reports and spawns
are never checked: a child's last word always reaches its parent. Each side's
count is read from its own log alone (`#idleRounds`: its `helm.bus.delivered`
from the other, its `helm.bus.sent` to the other, and the `tool_name` of the
events between), so a restart changes nothing and no order between two logs is
assumed. A refusal is a tool error naming `bus.chatterRounds`, and helm appends
one `helm.bus.chatter` to the root of each side's family, a note on its page;
one note per stall, keyed by the newest message between them. A loop where each
round does real work, such as a reviewer and a fixer going round, is never
caught: that is the budget's.

**The budget.** `unattendedTurns` is a backstop for the loops that do work each
round. It is a budget for the whole family (a session the user started and
everything below it): each bus message given to an agent, a spawn's brief, a
message or a report, spends one. A message sent to a session of another family
spends one of the sender's family too, as it is sent (`helm.bus.spent` in the
sender's log): otherwise a session with no family could spend another's
allowance and none of its own. What is spent is counted from the
`helm.bus.delivered` and `helm.bus.spent` events in the family's logs, less the
baseline in the root's newest `helm.bus.refilled`, so a restart resets nothing.
When it is spent, spawns and sends are refused, messages already sent are held,
and helm appends `helm.bus.parked` to the root: a card on its page that says the
sub-agents are paused, with a button that lets them go on. The user typing to
the root also refills it; typing to a child does not, since the child's page is
not where the family is steered from. The refill command is refused to anyone
but the user. The per-minute rate is kept in memory and starts over at a
restart; the budget is what bounds a loop.

`maxDepth: 2` leaves room for what the user's standing instructions ask of a
worker: the user's session, a worker under it, and a critic under the worker.
The orchestrator is a root, so its features are at depth 1 and their critics at
depth 2. A critic cannot spawn.

There is no cap on how many sessions work at once helm-wide: the user's own
sessions counted toward one (`maxLiveSessions`, now retired and ignored if a
config still names it), and a busy afternoon of their own work left the bus
refusing to start anything. The burn watch takes its place: it flags, and at an
extreme throttles, a family burning suspiciously fast. See
[bus-convergence.md](bus-convergence.md), "Burn watch".

Nor, by default, is there a cap on the children of one parent at work
(`maxLiveChildren` 0; it was 4). A fan-out of parallel sub-agents is what the
user wants, and the burn watch already flags a family with more than
`burnWorking` agent-started sessions at work, or spawning past
`burnSpawnsPerHour` (the user's call, 2026-12-16).

Set above 0, `maxLiveChildren` also applies to a message that would wake an idle
child. A `listening` session (its turn over, a background task of its own still
running) counts if the bus started it: it can start its next turn by itself, and
uncounted, a parent could hold any number of them. One the user started and left
listening, on a dev server say, takes no place, or it would use up the room for
as long as it ran.

## Two kinds of sub-agent

A Claude session in helm has both: the provider's built-in `Agent` tool and the
bus. They are for different work, and the system prompt helm gives every session
with the bus says which (`busInstructions`, written in code from the
configuration, so the limits it quotes are the ones enforced):

- the built-in sub-agent for short help that only reads: a search, a review, a
  devil's-advocate critique;
- a bus session for anything that writes, commits, runs long, or that the user
  might want to watch, steer or stop.

The agent is asked to say in a sentence why it chose the kind it did. The same
section teaches the bus: who can be addressed, how a message arrives mid-turn
and when idle, reports and `wait_for_session`, the two levels of words and what
verified words do not authorise, the limits, and what a refusal means.

**This is a convention, not enforcement.** Nothing stops a session from handing
a built-in sub-agent work that writes and commits. What would make it a rule:
the SDK denies one sub-agent type at a time (checked live: with
`disallowedTools: ["Agent(general-purpose)"]` that type was refused while
`Explore` ran), so helm could read the types a session offers at its start and
deny every one that can write. It is a denylist, which a new or project-defined
type slips through until helm knows it; that is why it is not built.
`bus.nativeSubagents: false` removes the built-in tool altogether, and the
system prompt then says the bus is the only way. The cost of that: skills and
slash commands that fan out to built-in sub-agents stop working, a session at
`maxDepth` cannot delegate at all, and every search costs a whole session.

helm follows the built-in sub-agents and background tasks of every session
(`src/host/tasks.ts`), lists them under the session in the sidebar, and lets the
user message, stop or promote one. That tracking is main's and is unchanged.

The orchestrator's standing instructions have it spawn one session per feature
and end its turn: each child's report starts a turn of the orchestrator's. An
accepted update restarts helm once nothing the orchestrator handed out is still
at work: none of its built-in sub-agents, and no session below it over the bus,
at any generation, that is working, waiting or listening. A child that ends in
the instant helm stops leaves its report owed, and the next start sends it.

## Asking to be archived

A session whose work is over says so with `request_archive({ reason })`. The
request is recorded at once (`helm.archive.request`, action `requested`) and
kept on the session (`archiveRequest`), and answered once the turn it was made
in ends:

- **With a parent**, it goes with the report of that turn: the envelope (or the
  wait's result) says the child asked, quotes its reason as an agent's words,
  and points at `archive_child`. If the parent archives it, that is that. If the
  parent's turn that was given the report ends without archiving it, or
  `archive_child` refuses, or no report of the turn goes up (the user alone
  drove it, or the family was stopped), or the parent is archived, or the user
  takes the child over, the request falls to the user (action `to-user`, with
  why).
- **Without one**, it is the user's from the start.
- It stands through later turns: a session often wraps up, is asked a clarifying
  question, and answers it, and is still done. It closes only when the session
  is archived, when the user turns it down, or when the agent withdraws it with
  `request_archive({ withdraw: true })` (`withdrawn`), which the tool and the
  bus prompt tell it to do when it takes on real new work. helm does not try to
  tell a question from new work itself: the agent can.

The user's rule: a session asks only once the pull requests it works on have
landed and shown green CI on the base branch (`src/host/archive-gate.ts`). Its
pull requests are those the details rail shows: from its branch, and those its
log links. One blocks while it is open or a draft, or merged with its merge
commit's check runs pending or failing (or none yet, where the pull request had
checks). A merge commit whose checks failed does not block once main has gone
green past it: each workflow that failed on it ran again later on main and
passed, and main is green now as the red CI watch reads it (`assessRuns`), so
the red was another change's, fixed after. Nor does one whose workflow runs
GitHub cancelled or skipped as newer commits superseded them (concurrency's
cancel-in-progress), leaving its checks pending or absent for good, once each
such workflow passed on a later commit of main that contains it
(`gh api
compare`). A closed one does not block, nor a merged one last updated
more than a day ago. `request_archive` refuses a blocked request, naming what
blocks and the `park_until` (`pr` merged, then `ci-green`) to use instead. Where
all that blocks is merged pull requests whose CI on main is failing, the user
may judge that red for themselves: the refused request is kept for the user
anyway, with why helm refused it (`archiveRequest.refused`), and the page offers
"Archive anyway" with that line; once main is green it stands as an ordinary
request. An open pull request or pending CI offers nothing. Where gh cannot say
(not installed, offline), nothing blocks, and the reply says so.

A message the session drafted for the user to send (`ask_user_to_send`) that
still waits on them (not marked Sent or done, not answered) holds a request too,
and is checked first: archived, the session would take the unsent draft with it
out of the user's sight. `request_archive` refuses, saying so, and keeps the
request for the user (`to: "user"`, its log `why` "held: ..."); while the draft
waits, the page's archive card reads "Asked to be archived; helm held it" with
**Archive anyway**, and once the user marks the draft Sent it is an ordinary
request (`archiveHeld` in `src/client/session-model.ts`). `archive_child`
refuses such a child too, and its request falls to the user. A standing request
is looked at again whenever helm reads the session's pull requests (the rail, a
turn's end, the lifecycle watch): blocked, helm takes it back (`withdrawn`, with
why) and holds it in memory, and offers it again (`requested`) once nothing
blocks. The user can archive any session at any time.

The page offers a request that is the user's only once the session rests (idle,
or stopped on an error): an Archive card, with the reason, Archive, "Keep it,
say nothing", and a box to say what is left, and a dashed "archive?" mark on its
sidebar row. Keep closes the request (`dismissed`), and so does sending words
from the box, once they are sent; Archive is the ordinary archive.

`archive_child({ sessionId })` lets a parent archive a child of its own, whether
or not it asked, so a child of another provider, which has no helm tools and
cannot ask, can still be put away. helm refuses (and a request the child made
falls to the user) unless the child:

- is the caller's child, and the caller is not in, or under, `plan` mode;
- is done: not working, waiting or listening, no permission request or usage
  credits question open, no background work the provider reports running, no bus
  message it has yet to be given, and no descendant at work;
- has landed its pull requests green, by the rule above (a refusal for this
  stays the parent's: offering it to the user would offer what the rule
  forbids);
- is clean: the linked worktree its directory is in, if it is in one, has no
  uncommitted change or untracked file that is not ignored. A worktree that has
  been removed is clean. A directory that is no linked worktree (the parent's
  own, the repository's root) is not checked: its changes are not one child's.

The pull-request check runs first, as it asks GitHub; the rest and the archive
are one synchronous step, so nothing starts the child between them. Archiving is
the user's archive, reversible from the archived list, and its family is stopped
as when the user archives it. Every archive and unarchive, the user's or a
parent's, is logged as `helm.archived` with who did it (`session:<id>` for a
parent) and whether it answered a request.

## The user's three actions

What the user can do with a provider's sub-agent they can do with a bus child:

| Action  | Built-in sub-agent                                | Bus child                                      |
| ------- | ------------------------------------------------- | ---------------------------------------------- |
| Message | `message-subagent`, from its overlay              | Its own page's composer: an ordinary `prompt`. |
| Stop    | `stop-subagent`                                   | Stop on its page or its row's menu.            |
| Detach  | `promote-subagent`: stopped, made a session anew. | `detach-session`: the same session, set free.  |

`detach-session` (the row's menu, "Make it a session of your own", or Detach in
the child's header) is the user's alone. The child is not stopped. Its
`parent_id` is cleared, and its log takes the same `helm.promoted` event a
promoted sub-agent's does, so it is told, ahead of the next thing it is given or
at once if it is in a turn, that it answers to the user now. From there:

- It reports to nobody. Its later turn ends write no `helm.bus.turn`.
- Its former parent is told in helm's words, through the ledger (a
  `helm.bus.received` of type `detached`, which no agent wrote), so a restart
  does not lose the word and an idle parent is woken to replan. A parent blocked
  in `wait_for_session` on the child has the word as that call's result instead,
  once. The parent's tools refuse the child from then on.
- What the parent had sent and the child had not yet been given is never given.
  It stays in the child's log for the user to read.
- The sessions the child started stay its children. It heads a family of its
  own: it carries over the record of worktrees its old family could start in,
  starts with a full allowance of turns, and is outside its old parent's stops,
  mode changes and limits.

Where a provider cannot be addressed directly, a message to a built-in sub-agent
goes through its session's agent, which is asked to retype it (`via: "parent"`).
That is weaker than a bus relay: helm did not carry the words, so it cannot say
they arrived as typed, and the page says so under the message.

## Other providers

A lead often wants a second opinion from a model that does not share its blind
spots: "spin up a Gemini sub-agent to critique the design". So a Claude session
may start a child of any provider helm offers, by naming it in `spawn_session`'s
`provider`: its id, its label, or a name a person would use for it (`gemini`,
`gpt`; `aliases` in `providers.ts`). Left out, the child takes its parent's
provider, as before. Where helm offers only Claude the parameter and the
instructions about it are left out.

**How such a child is held.** Every rule above applies, with these for the gap
between providers:

- **Width.** Every provider's modes sit on one scale, read by
  `modeWidth(provider, mode)` (see "How wide a session is" under Authority). The
  child takes the widest of its provider's modes that leaves it no wider than
  anything above it (`#modeWithin`, by `fitMode`); a Claude parent in Accept
  edits gets a Codex child in Read only, since Codex has nothing between. Where
  every mode is wider the spawn is refused. `send_message`'s width check
  compares on the same scale.
- **Sandbox.** Under a confined session a child of another provider is held as a
  move holds one ("Sandbox across providers" under Authority): a Claude child is
  sandboxed, a Codex child keeps a mode Codex confines itself, and an
  Antigravity child, which helm cannot sandbox, starts in `plan`. This default
  replaced refusing the spawn; it is provisional until the user decides it.
- **Cost.** No provider says what its models cost against another's, so a child
  of another provider runs on its provider's default model, and a `model` named
  for one is refused. The user can change it.
- **Login.** It runs on the everyday profile of its provider that
  `chooseProfile` picks, as a child on its parent's provider does.
- **Directory.** A provider loads its own settings, hooks and MCP servers from
  the directory (`.gemini/`, `.codex/`), which a session of another provider
  never vetted. So the repository must already be known to that provider: the
  user has run a session of it there. A spawn never trusts a directory for any
  provider.

**What the child has.** The bus tools, as any session: Claude's in process,
Codex's and Antigravity's as an MCP server over helm's tool socket
(`tool-socket.ts`). Its instructions name its own provider's sub-agent tool,
and, since neither Codex nor ACP carries an input's origin, tell it that only an
input with no helm line is the user's. A driver without tools (`sessionTools`
false, a test's fake) gives a child `childInstructions` instead: its last
message each turn goes back as its report.

**Reading its turns.** The bus finds a turn's end by the normalized `result`
kind every dialect maps to, whether it ran to its end by the dialect's own word
(`turnSucceeded` in `dialect.ts`: Claude's `success`, Codex's `completed`, ACP's
`end_turn`), and its final text by `spokenText`: Claude's result, Codex's last
`agentMessage`, or ACP's last whole text message, never a thought, a fragment or
an image. The text is looked for only in the turn being reported, back to the
turn end before it, so a turn that said nothing is reported as saying nothing. A
turn cut off with no turn end of its own (stopped and prompted again at once, or
cut off by a restart of helm, which logs a note saying so) runs into the next
one; what it said is reported labelled as said before the stop or restart, not
as the later turn's answer. Events a provider's own sub-agent logs into the
session (a Codex thread the child started, marked with `parentToolUseId`) are
not the session's: their words and turn ends are skipped.

**Not yet.** A Codex or Antigravity session has no bus tools, so it cannot lead.
The plan for that: the same tools through a small stdio MCP server that helm
starts for the session and that calls back into the host over a local socket
with a per-session token; the handlers, the checks and the event log are
unchanged. Codex has no origin field to be told, so there the envelope alone
carries the two levels.

## UI

Children are listed under their parent in the sidebar, after the parent's own
built-in sub-agents and background tasks where it has any. Bus messages in and
out are drawn apart from the human's messages, each naming the other session and
linking to it; the user's relayed words have their own block inside one, and a
parked family shows a card with its refill button. A peer's message held for the
user's yes shows a card under it with "Pass it on" and "Discard", and is marked
as not given to the agent until it is. A child is an ordinary session: the human
can message it, stop it and answer its held acts from its own page, and take it
over from its row's menu or its header. A parent's log shows a note, with a
link, where a child of its was taken over.

## Known gaps

- A child whose turn ends with no turn-end event (an interrupt the provider
  never confirms) does not wake a parent that is not waiting on it.
- A child's turn the user interrupted is reported to its parent as cut short, if
  the bus drove it. The parent may try again.
- A child of another provider cannot report mid-turn or ask its parent a
  question; it speaks only through its final message each turn.
- Antigravity's `plan` counts as width 0 like Claude's. `agy`'s help calls it
  "research and plan without making changes", but `providers.ts` says "plans
  before it executes a task", and the binary carries a two-phase plan mode in
  which leaving plan hands over to an execution turn. Whether `agy acp` in
  `plan` ever acts without asking the client is unchecked: it needs one small
  live check, which waits on the user. If it does act, a Gemini child narrowed
  to `plan` (as under any confined session) is wider than the user chose.
- Messages upward are not checked for mode width (see Authority).
- `wait_for_session` on a child that has ended no turn since its last report
  says the report was already given and does not repeat it; `read_session` shows
  the child's final message again. It is a read, and spends nothing.
- A wait takes a child's report even while the family is parked, as a wait on a
  turn that ends while it blocks always has: the parent asked for it in a turn
  already running, so it is given and spent past the allowance. It takes them
  ahead of anything else the parent is owed and is held from, so they may reach
  the parent before older messages from others.
- A report a wait took or made, cut off by a restart before the provider logged
  the wait's own result (or whose wait call was never logged), is given again as
  a message, so the agent may see it twice and it is spent from the budget once
  more; helm prefers that to never.
- Which families were stopped is kept in memory: a spawn in flight across a
  restart of helm is lost with the process, so nothing needs it after one.
- A message held because the user widened the child past its sender stays held
  until the widths agree again. The sender is not told.
- helm cannot see whether Antigravity's own settings turn its sandbox on, so an
  Antigravity session always counts as unconfined: under a confined session it
  is held to `plan`, even where it is confined.
- Codex's `auto` counts as confined, but how far its sandbox reaches is Codex's
  own `config.toml` (`[sandbox_workspace_write]`: `network_access`,
  `writable_roots`), which helm does not read or pin. A user who widens it there
  widens every Codex session in `auto`.
- The user moving a child to another directory (main's move) is the user's act
  and is not checked against the rule for where a spawn may start.
- The limits on forging a relay at the level of the model: see "What remains
  forgeable".
- Which kind of sub-agent a session uses is asked of it, not enforced (see "Two
  kinds of sub-agent").
- A detached child cannot be given back to its parent.
- A sender whose held message the user lets pass is not told so; the answer, if
  one comes, is what tells it.
- A session is found and read by every other unless the user keeps it private,
  one at a time: there is no setting that starts sessions private.
- An agent can bring back a session the user archived, without the user's yes.
  The user is shown who and why, and can archive it again; a session that was
  wider than the caller is the user's alone to bring back.
- A peer in another repository with the same mode can be asked to act where the
  sender could not unasked (see "Reaching any session").
- A session of another provider can be sent a peer's message and cannot answer
  it; the sender is told so.
- A child's message to its parent, not yet given when the child is taken over,
  is still dropped, though a peer's would now be given.
- A report the parent had not yet been given when its child was detached is
  still given, before the word that the child was taken over.
