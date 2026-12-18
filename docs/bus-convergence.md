# Bus convergence: ending loops without counting every turn

Status: built 2026-12-16; `docs/agent-bus.md` describes what runs. Where the
build departs from this design:

- **Peers.** Since this was written, any session can message any other
  (`send_message` to a peer). The chatter rule is about any two sessions, not
  only a parent and its child, and "Ending well" speaks of a message from any
  session, not only a report. So the "Sibling ping-pong: No" row below no longer
  holds; the chatter rule is what stops it now, and the budget behind it.
- **Counted per log.** A log's `seq` is its own, so the two logs of an edge have
  no common order. Each side's count is read from its own log: the rule refuses
  when the last `chatterRounds` messages each side was given from the other each
  found it doing no work before it wrote back. For messages that alternate this
  is the "last six with no work" below.
- **Where the stop shows.** `helm.bus.chatter` is a note on the root's page (in
  the root of each side's family, for peers), not a new "needs you" in the
  overview: the refused agent's turn ends saying what it needs, and the overview
  already picks that up.
- **`run_on_machine`** is one of helm's tools, and counts as work.

Written 2026-12-16 at the user's request: runaway loops are an edge case. They
want a simple cap for when things really go crazy, and the bus itself should
converge and not ping-pong.

## The short version

- **Keep the budget, at 300, not 30.** Same mechanism, same card, same refill.
  At 300 it is a downside cap that legitimate orchestration does not reach.
- **Add a chatter rule.** On one parent–child edge, a `send_message` is refused
  when the last three round trips on that edge had no real work on either side.
  "Real work" means a tool call other than helm's bus tools. This catches the
  ping-pong itself, at the moment it starts, and leaves busy work alone.
- **Tell the agents.** Change the bus instructions: never acknowledge a report;
  never wake an idle session without work or a decision for it; stop re-spawning
  something that failed twice. This costs nothing.
- **Show the refill note only when something resumes.** That is, only when the
  family was parked.

## How turns start today

All of this is in `src/host/bus.ts`. A bus turn starts in four ways:

1. `spawn_session` gives a new child its brief.
2. `send_message` to an idle session starts a turn. To a working one, it joins
   the running turn and starts nothing.
3. A child's turn ends and was driven by the bus (`#turnEnd`, `owed`). Its final
   message goes to the parent as a report, and the report starts a turn in an
   idle parent.
4. `wait_for_session` takes a report as a tool result, inside a turn already
   running. That starts nothing.

Each of these is a `helm.bus.delivered`, and each spends one of the family's
`unattendedTurns` (`#budget`). Typing to the root refills the budget
(`#refill`), and so does the card's button.

## 1. Failure modes

Here is what can actually loop, and what already stops it.

| Loop                                                                                                                                 | Possible today?                                                                                                                      | What bounds it now                                                              |
| ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| **Courtesy ping-pong.** A child reports; the parent says "thanks"; that wakes the child; the child says "you're welcome"; and so on. | Yes. Every round needs the parent to choose to send, since reports are automatic.                                                    | The 30-turn budget. Nothing else.                                               |
| **Q&A without work.** The parent asks, a critic answers from memory, and the parent asks again.                                      | Yes.                                                                                                                                 | The budget.                                                                     |
| **Non-converging review/fix.** A reviewer keeps finding issues and the fixer keeps fixing them.                                      | Yes. Each round does real work.                                                                                                      | The budget. It looks exactly like productive work (see Evidence).               |
| **Re-spawn of a failing child.** A child fails, so the parent spawns another with the same brief.                                    | Yes.                                                                                                                                 | `spawnsPerHour` 20, the burn watch, and the budget.                             |
| **Two-level relay.** A grandchild reports to a child, whose turn ends in a report to the root.                                       | Yes. One grandchild turn becomes at most one root turn, so there is no amplification beyond fan-out.                                 | Depth 2, the budget.                                                            |
| **Child asks, parent answers.** The child's `send_message` wakes the idle parent, and the reply joins the child's running turn.      | Two parent turns per child turn at most: the question, then the report.                                                              | The child must be working to send, so this is bounded by the child's own turns. |
| **Sibling ping-pong.**                                                                                                               | No. Siblings cannot address each other; only the parent routes between them.                                                         | Structural.                                                                     |
| **User-driven turn waking the parent.**                                                                                              | No. A turn only the user drove is not reported (`#turnEnd`).                                                                         | Structural.                                                                     |
| **Duplicate reports.**                                                                                                               | No. There is one `helm.bus.turn` per turn end, and a report a wait took is never sent again as a message.                            | Structural (the report-once ledger).                                            |
| **Delivery retry loop.**                                                                                                             | No. A failed delivery stays owed and is retried only on real triggers, never after an error status.                                  | Structural.                                                                     |
| **`wait_for_session` spin.** The parent calls wait again and again on a child that has nothing new.                                  | Within one turn only. It answers at once that the reports were all given. It starts no turns and spends nothing from the budget.     | The model's own judgement, and the provider's turn limits.                      |
| **Cross-provider child** (Codex, Gemini).                                                                                            | Same as the Claude rows above, but the child cannot initiate. It speaks only in its report, so every round needs the parent to send. | Same.                                                                           |
| **A family stopped by the user.**                                                                                                    | No. That turn is not reported (`FAMILY_STOPPED`).                                                                                    | Structural.                                                                     |

The structural fact that matters most: **every round of a loop needs some
agent's `send_message`** (or a spawn). Reports are automatic, but a report only
answers a turn the bus started. So the place to stop a loop is the send, not the
report. Holding a report would leave a parent blind.

### Evidence from the live DB

From `data/helm.db`, read-only, on 2026-12-16:

- **Volume.** 132 bus messages in total: 36 spawns, 65 reports and 31 messages.
  There are 76 sessions, and 36 of them are children.
- **No pleasantries.** The shortest `message` an agent ever sent was 308
  characters (a "main has moved, rebase" instruction). The average was about
  1,400. No agent has sent a thanks or an acknowledgement. The shortest reports
  are 79 and 96 characters, and both are real status.
- **Parks.** The budget parked once: family "Handoff follow-on subagents",
  2026-12-16 02:19Z. That was legitimate orchestration (13 children, 75 turns in
  about 50 minutes, peaking at 47 bus turns in one clock hour). It stayed parked
  for about 13 hours, until the user came back at 15:05Z.
- **Refills.** There have been 20 refills, all of the `prompt` kind (the user
  typing to the root), and all but one were with nothing parked. Each of those
  19 drew the "Sub-agents may go on" note for nothing.
- **The longest single edge was a legitimate review loop.** The parent and child
  `d5bc0d67` alternated message → report seven times in 50 minutes, and the
  messages were the reviewer's findings. The child made 30, 24, 16, 17, 19, 6
  and 2 tool calls per round: plainly converging. A detector that counts
  alternations would have stopped this. A detector that looks for "no work"
  would not.

The conclusion: the budget has never caught a runaway, and it has stopped real
work once, overnight.

## 2. Convergence by construction: the options

| Idea                                                                      | Cost                                                                    | Could wrongly block                                                     | Verdict                                                                                                                                  |
| ------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| **Instructions to the agents**                                            | Text only                                                               | Nothing                                                                 | **Do it.** It is first-line prevention, and the evidence says agents already mostly behave.                                              |
| **Chatter rule** (refuse a send after K round trips with no real work)    | A log scan per send, about 60 lines, plus tests                         | A Q&A dialogue where neither side uses a tool, three times running      | **Do it.** It catches the real ping-pong and none of the work.                                                                           |
| Count alternations on an edge, regardless of work                         | Small                                                                   | The seven-round review loop above                                       | No.                                                                                                                                      |
| "Made progress" from commits or file diffs                                | Each provider and each worktree needs its own probe; git calls per turn | A read-only critic, a design discussion                                 | No. Tool calls are a good enough proxy, and providers already normalize them (`normalize.ts` sets `toolName` for Claude, Codex and ACP). |
| Don't wake on acknowledgements (a length or keyword heuristic)            | Small                                                                   | "Land it." and "Go ahead": short, real instructions                     | No. Use instructions instead; the chatter rule catches what slips through.                                                               |
| A `wake: false` flag on `send_message` ("FYI, take it at your next turn") | A new tool argument and a held-until-next-turn state                    | Nothing, but agents rarely use flags well                               | Not now. Revisit if FYI traffic shows up.                                                                                                |
| Dedupe identical messages to the same target                              | Small                                                                   | A deliberate retry after a transient failure                            | No. It is subsumed by the chatter rule: an identical resend with no work between is chatter.                                             |
| Hold a report from a child that did no work                               | Small                                                                   | It blinds the parent: "I couldn't, here's why" is a report worth having | No. Reports always flow.                                                                                                                 |
| Reports "only once per task"                                              | helm has no notion of a task                                            | Follow-up rounds                                                        | No. Once per turn end is already structural.                                                                                             |
| Refuse a spawn whose brief matches a sibling that failed                  | A text comparison                                                       | A legitimate retry after the user fixed something                       | No. It is covered by `spawnsPerHour`, the instructions, and the cap.                                                                     |

### The chatter rule, precisely

- **Edge.** An edge is a parent and one child.
- **Message on the edge.** A message on the edge is a `helm.bus.sent` from one
  to the other, of type `message` or `report`. A spawn brief counts too, as the
  edge's first message.
- **Work.** One side _worked_ after a message it received if its log holds a
  tool call between that `helm.bus.delivered` and its next message on the edge
  (or now, for the caller), and that tool call is not one of helm's bus tools
  (`mcp__helm__*`, or the same names however a provider prefixes them).
- **The check.** On `send_message` from A to B, walk back over the edge's
  messages, newest first. If the last `2 × chatterRounds` messages (default 3
  round trips, so 6 messages), plus the send now, all had no work by their
  receiver, refuse.
- **The refusal.** "You and B have traded 6 messages with no work in between;
  helm stops passing them. End your turn and say what you need, or do the work
  yourself."
- **What resets it.** Any real work on the edge resets the count, and so does
  the user typing to either session. The user's prompt is a `helm.prompt` in
  that log, which the walk stops at.
- **Only sends are checked.** Reports are never held, so a child's last word
  always reaches its parent.
- **The child side of the walk.** A child turn the bus started already has a
  `helm.bus.turn`. The walk can read the turn's tool calls from the events
  between `delivered` and `ended`.
- **What happens next.** The refused agent's turn ends. If it is a parent,
  nothing wakes, and the loop is over. If it is a child, its report goes up
  once, and the parent sees the refusal in it. No park and no card are needed:
  the loop simply stops converging into more turns. Its last message reads as
  something that needs the user, and the overview's question and "needs you"
  marks pick that up.
- **What the user sees.** A refusal is a tool error, visible in the transcript.
  helm also appends one `helm.bus.chatter` note to the root, for the overview's
  fold: "A and B stopped: six messages with no work."

The threshold is 3 round trips because a real Q&A (ask, answer, follow-up) fits
in two. Three exchanges with no tool calls on either side is talk. Set it with
`bus.chatterRounds`; 0 turns the rule off.

## 3. The downside cap

Keep `unattendedTurns`, and raise the default from 30 to **300**:

- **Generous.** The busiest family on record used 85 bus turns over 14 hours,
  and at most 47 in an hour. 300 is about six hours of that peak with nobody
  looking, or a whole night of normal work.
- **Still a cap.** A runaway that does real tool work each round (the
  non-converging review, the failing re-spawn) gets through the chatter rule. It
  is the one loop only a count can stop. At 300 turns it stops within hours.
  With the burn watch below, a family that burns fast is flagged within a minute
  or two, long before 300 turns.
- **Nothing new.** It is the same mechanism (`#budget`, `#park`, the card, the
  `refill` command). Its semantics, durability and restart behaviour are already
  tested.

When it trips, nothing changes from today. Spawns and sends are refused with
`bus.unattendedTurns` named. Owed messages are held, not lost. The root gets
`helm.bus.parked`, which is the "Sub-agents paused · Let them go on" card, and
which the overview also shows (`overview.ts` reads it). The user resumes by
pressing the button or by typing to the root. Either one writes
`helm.bus.refilled`, and everything held is given.

**Considered and deferred: a quota cap.** The alternative is to park an
unattended family once it has spent N points of a usage window of its profile
(`profile_limits.utilization`) since the user last looked in. It measures the
real cost. Four things count against it:

- `utilization` is per profile, not per family, so the user's own sessions and
  other families move it;
- it is null or stale for some windows;
- a family can span profiles and providers;
- quota running out already stops at the overage "Needs you" card, which costs
  no credits.

Revisit it if 300 turns proves either too loose or too tight.

### Burn watch

The helm-wide cap on working sessions (`maxLiveSessions` 8) is gone: it counted
the user's own sessions, and on busy days refused the parallel sub-agents the
user wanted. The per-parent cap (`maxLiveChildren` 4) went the same way and for
the same reason; it is now 0, no limit, unless a config sets it. In their place,
a meta-process that looks for suspiciously high burn and flags it, or throttles
it (the user's call, 2026-12-16).

About once a minute the host runs `Bus.checkBurn`. It samples, in memory, the
turns each family was given (`helm.bus.delivered`) and each account's usage
windows, and judges the last hour (`assessBurn` in `src/host/burn.ts`):

| Key                   | Default | Flags a family when                                                  |
| --------------------- | ------- | -------------------------------------------------------------------- |
| `burnTurnsPerHour`    | 120     | the bus started more turns than this in it in the last hour.         |
| `burnSpawnsPerHour`   | 60      | agents helm-wide started more sessions; laid on the biggest spawner. |
| `burnWorking`         | 20      | more agent-started sessions work at once helm-wide; on the busiest.  |
| `burnFiveHourPerHour` | 40      | an account's 5-hour window climbed more points; on its busiest.      |
| `burnWeeklyPerHour`   | 8       | an account's weekly window climbed more points; on its busiest.      |
| `burnAutoFactor`      | 2       | at this many times a threshold helm throttles by itself; 0: never.   |

0 turns a signal off. The defaults sit well above a busy afternoon (three or
four orchestrators, ten or twelve sessions working, the busiest family at 47 bus
turns an hour). An account's climb is laid only on a family with sessions
working on that account; the user's own work alone is not the watch's business.
Samples live in memory, so a restart starts the hour afresh, which can only read
low.

A flag is `helm.bus.burn` in the root's log. The root's row goes to Needs you
("burning fast") and its overview shows the card: what is burning and how fast,
with **Throttle** and **Dismiss**. Throttle writes `helm.bus.parked` with
`reason: "burn"`: the same park as a spent allowance, so spawns and sends are
refused and owed messages (reports, wakes) are held. The card then offers **Let
it continue**, the `refill` command; typing to the root lifts it too, as it does
a spent allowance. Dismiss writes `helm.bus.burn-ok`, and the family is not
flagged again for an hour; lifting a throttle does the same. Dismiss starts
nothing: the flagged family was never stopped, so it goes on as it was. The card
says "Dismissed" at once, on whichever page of the family it was answered, and
every overview in the family is pushed again, so it leaves every page. At
`burnAutoFactor` times a threshold helm throttles at once and the card says so.

The resource coordinator (`docs/coordinator.md`) is a second source for the same
flag and throttle. It meters the tokens a request spends, has a model judge
whether that spend fits what was asked, and on a first "wasteful" raises the
flag (signal `tokens`) and nudges the busiest working session; on a second it
throttles the family and also stops the turns running in it, which are told to
carry on when the throttle is lifted.

## 4. What to remove or change

- **`unattendedTurns`.** The default goes from 30 to 300, and the key keeps its
  name, so existing configs and tests stand. The `#requireBudget` and `#park`
  messages are unchanged apart from the number.
- **The refill note.** In `src/client/model.ts` (~674), note "Sub-agents may go
  on" only when a `helm.bus.parked` came after the previous `helm.bus.refilled`,
  that is, when the refill actually released something. The host keeps writing
  `helm.bus.refilled` on every root prompt that had spent anything: the baseline
  in it is what the budget counts from, and the log is append-only. Check that
  `src/host/overview.ts` and `host.ts` (~5017), which read the same kinds, still
  agree.
- **The bus instructions.** Rewrite `busInstructions` "Limits" to say "300
  turns", and add a short section "Ending well":

  > A message to an idle session starts a turn and spends the user's quota. Send
  > one only when it carries work or a decision. Do not answer a report that
  > needs nothing more: no thanks, no "got it", no "standing by". When a child
  > fails twice at the same thing, do not start it a third time: do it yourself
  > or end your turn saying what you need from the user. As a child, finish the
  > brief and end your turn; your final message is your report. Ask your parent
  > only what you cannot decide yourself.

- **New config: `bus.chatterRounds`.** The default is 3, and 0 turns the rule
  off.
- **docs/agent-bus.md.** Update the Limits table and the paragraph "The rates
  alone would let a parent and child thank each other all night…", which now
  names the chatter rule as what stops that, and the budget as the backstop.
- **README.md.** Bring its section on the bus up to date wherever it names 30.

## 5. Recommendation and plan

The smallest set that does the job:

- the instructions;
- the chatter rule;
- the budget at 300;
- the quiet note.

Each step lands alone, through a worktree, with `deno task check` and
`deno task test` passing.

1. **The quiet refill note.** This is client only. In `model.ts`, emit the note
   only for a refilled event that closes an open park.
   - Tests (`test/model_test.ts`, `test/overview_model_test.ts`): a refill with
     no park before it gives no note; a park and then a refill gives the note
     and closes the card; park, refill, refill gives one note.
2. **Instructions.** Add "Ending well" and update the Limits wording in
   `busInstructions`.
   - Tests: the existing instruction tests (`bus_test.ts`) assert that the new
     paragraph and the configured numbers appear.
3. **The chatter rule.** In `src/host/bus.ts`, add `chatterRounds` to
   `BusConfig` and `DEFAULT_BUS_CONFIG`, and add
   `#requireProgress(caller,
   target)`, called in `send_message` beside
   `#requireBudget`. It reads the edge's messages from the two logs (the
   `helm.bus.sent` events in each, by `to`), plus the tool events after each
   delivery. It needs a store query for "tool events in a session between seq a
   and b, excluding names", or reuses `eventsOfKinds`. Then append the
   `helm.bus.chatter` note and render it in the overview fold.
   - Tests (`test/bus_rules_test.ts`, with the fake driver):
     - six alternating messages with no tool calls refuse the seventh send;
     - a tool call by either side anywhere in the six lets the send through;
     - the user typing to either session resets the count;
     - a report is never held by the rule;
     - `chatterRounds: 0` disables it;
     - bus tool calls (`mcp__helm__send_message`, `read_session`) do not count
       as work;
     - a Codex-style and an ACP-style tool event do count;
     - the rule holds across a restart, since it reads only the log;
     - the seven-round review loop from the Evidence section, replayed, is never
       refused.
4. **The budget at 300.** Change the default in `DEFAULT_BUS_CONFIG`, and update
   `docs/agent-bus.md` and the README.
   - Tests: the existing budget tests set `unattendedTurns` explicitly, so they
     stand. Add one that asserts the default is 300 and that the instructions
     say so.

Steps 1 and 2 are independent and tiny. Step 3 is the real work. Step 4 is
better landed after step 3, so the cap is never raised without the chatter rule
in place.

## 6. Safety framing

This changes what agents may do without the user, so here it is plainly.

**What becomes allowed that was not:**

- A family may run about ten times as many bus-started turns without the user
  looking in: 300 instead of 30. In practice that means hours of unattended
  orchestration instead of tens of minutes, and that much more of the user's
  subscription quota spent while they are away.
- Nothing else widens. No new tool, no new mode, no new reach.

**What becomes refused that was not:**

- A seventh message on an edge after six with no work. This is new, narrow, and
  can be turned off.

**What bounds remain, unchanged:**

- depth 2;
- 4 live children per parent and 8 working sessions;
- 10 messages a minute per session;
- 20 spawns an hour per family;
- a park card and held messages when the budget is spent;
- quota exhaustion stopping at the overage "Needs you" card, never spending
  usage credits;
- reserve accounts only with the user's yes;
- permission width: a session never directs a wider one, and `plan` above holds
  messages;
- sandbox and worktree rules for where a child may start;
- the user stopping or archiving a session, which stops its family.

The user asked for this direction. Implementing it still lands as ordinary
changes to helm, step by step, under the usual review.
