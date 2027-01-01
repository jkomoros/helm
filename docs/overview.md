# The overview of a session

Status: built (v1), with agent-made marks, reviews and assumptions.

## Why

A session's page was a chat transcript. Coming back to one, the user had to read
back to work out what they were trying to do, what was done, what was pending,
and how the sub-agents fitted in. Their work has a shape: the agent researches
with sub-agents, has its design attacked by adversarial sub-agents, then pitches
it (the problem, why the design is well layered, why it will not be regretted in
six months); there is some back and forth; then an orchestrating agent runs a
swarm of sub-agents to completion. What they want on returning is that shape,
not the scroll: the latest pitch, where the work below stands, and what waits on
them, with the chat a click away.

The overview is a **view** over a session. It reads what the log and the
family's logs already record and adds two small records: marks, which the agent
makes of its own pitches with a bus tool and the user may override, and the
user's decisions. Marking is the agent's job, not the user's: the agent knows
when it is putting a pitch to the user. Apart from that tool, it changes nothing
about how a session or the bus runs.

Revisit this design if sessions start writing structured progress of their own
(then the overview should read that, not infer it), or if families grow past a
few dozen sessions (then the family needs paging, see the defaults below).

## What the user sees

Every session opens on its overview. The header has an `Overview | Chat` toggle;
the choice is kept per session in the tab (`ViewChoice` in
`src/client/overview-model.ts`). Chat opens the existing transcript: a drawer
over the overview on a wide window, the whole pane on a phone (760px and below).
A plain chat with no marks and no sub-agents shows a slim overview: the status
line, its newest reply, and the composer.

The order puts what the agent put to the user first and the conversation's
newest last, just above the composer, where a chat has it (`overviewLayout` in
`src/client/overview-model.ts`).

From the top:

- **Family.** Above the goal, only when the session has family: where it sits
  among the others, so the user always knows whether it is a sub-agent and can
  reach its relatives in one tap (`familyOf` in `src/client/family.ts`,
  `familyStrip` in `src/client/family-view.ts`). The first line is a breadcrumb,
  root first, ending in this session in bold: "team Night run › Orchestrator ›
  Reviewer › this". Archived ancestors stay in it, muted: they are the real
  lineage. An adopted session's parent is its heir (adoption rewrites
  `parentId`). A team's root has its team at the head. Past three above, the
  middle folds to "…". The second line has chips: "beside", the others its
  parent started (for a team's root, "teammates", the team's other roots), and
  "started", the sessions it started. Each chip has its status dot and an amber
  border while it needs the user, folds to "+N more" past six, and archived ones
  wait behind "N archived". Every link opens that session on its overview. Each
  line scrolls sideways instead of wrapping, so the strip is never more than two
  lines and never pushes what needs the user down on a phone. A root the user
  started, with nothing live under it, shows none. Work (item 5) stays the place
  for each child's report and landing; the strip is only the map.

0. **Goal.** Under the family strip, always shown and never folded: a short
   quiet paragraph of what must be true before this session is done, so the user
   can reorient at a glance. Its label says who wrote the version shown: "goal ·
   set by you", "goal · set by the agent" or "goal · updated by the agent", and
   "Previous" shows the version before it. Clicking it, or Edit, opens it for
   the user to rewrite in place (⌘↵ saves, Esc cancels). With none, a muted "No
   goal yet" opens the same box. A child's goal is on its Work row: on hover of
   its name, at the top of its report when opened, and under the row while it
   has no report. The sidebar row's tooltip has it too.
1. **Status line.** The session's state and what it is doing now, from its
   newest open tool call ("Working · running deno task test", "editing bus.ts");
   while it rests and a session below works, which one and on what; then how the
   family below stands ("below: 2 working, 3 done, 1 failed"). Deterministic, no
   model (`statusLine`, `activityOf`). A session listening on a background task
   says what it waits on instead of "Listening": "Waiting on CI · PR #123" for a
   `gh pr checks` or `gh run watch`, "Waiting on CI · acme/app#123" for a
   `prwatch` or a watch by the PR's URL, else the command, short
   (`backgroundWait`). When the landing already fetched knows that pull request
   (the session's own, a child's, or another repository's), its checks replace
   the watch's word, so a stale watch hides no red CI: "Listening · PR #123
   checks failing", "… checks passing", "… merged" (`withChecks`,
   `landingPulls`). Hovering the status, here or on the sidebar row, shows that
   and the command whole, and what it parked on (`waitingOnTitle`). Under it,
   the session's own **lifecycle** line (see Lifecycle below). **Progress**,
   under that, only while the session works: how far the turn it is running has
   got (`src/host/turn-progress.ts`, `progressSection`). Its own plan, as its
   provider's todo list last set it this turn (Claude's `TodoWrite`, Codex's
   `turn/plan/updated`, Antigravity's `update_steps`, ACP's `plan` update),
   drawn as a checklist (✓ done, ● under way, ○ to do); the last six steps of
   the turn, newest first, a line each ("edited folds.ts, store.ts", "ran deno
   task test: 1806 passed", "committed "Slice 1…"", "opened PR #175"), reads and
   searches left out and edits in a row folded into one; "N earlier steps · open
   Chat"; and a line of counts: how long the turn has run, commits, files
   changed, pull requests opened and merged. Derived from the tool events the
   overview fold already reads since the newest turn end, started over at each
   turn end, so a restart rebuilds it from the log. A pull request is counted
   from the URL `gh pr
   create` prints, a commit from git's "[branch abc1234]"
   line. While a new turn runs, the latest reply, when it is still the turn
   before's last word, folds to one line, "latest reply · from the previous turn
   ▸", so a question the user already answered never reads as asked now.
2. **Marks**, right under the status line. The pitch first: the newest version
   of the `pitch` mark: "PITCH v3 · marked by the agent · 2 turns ago" (or
   "marked by you" for the user's override, with "your words" on a prompt of
   theirs), the text as helm copied it, and "what changed since v2 ▸", which
   opens a paragraph redline in place of the text. Approve, and a box whose
   words go as the notes of an approval ("Approve with notes") or as a push back
   ("Push back"): one `prompt` with `decides`, so helm records the decision
   before the words reach the agent, framed as it. Approve with words or files
   in the box sends them as its notes: it never drops them. The pitch or plan
   the session waits on is headed "Waits on your decision", and its Approve
   takes `y`, except while its box holds words. Other labels (`plan`, `report`,
   `done-when`, the user's own) follow as cards of their own, newest first; the
   overview has no control to mark one. Mark cards are drawn whole while they
   are open: they are the point. Below the open ones, one quiet "N earlier ▸"
   lists the closed ones, one line each, in the same order: a mark the user
   decided on, "pitch v1 · you pushed back · 2 turns ago ▸" or "plan v1 ·
   approved ✓ ▸", which opens the whole card under it; then one gone stale; then
   one dismissed, "report v2 · dismissed ▸", with Put back. A new version of the
   label replaces it, open again. With no mark open, the newest closed one keeps
   its line above "N earlier", unless the user dismissed a newer one
   (`liftedMark`): where the session last stood is never only behind the fold. A
   mark gone **stale** folds the same way, so nothing on the overview reads as
   something the user still owes when it may no longer hold (`markStale` in
   `src/host/mark-stale.ts`): a report or other label the agent marked (not a
   pitch or plan, which wait on a decision) once the user has typed to the
   session since its turn ended, "report v2 · you replied since ▸"; and any mark
   10 turns back, or over 24 hours old once the session has had a turn since,
   "report v2 · 35 turns ago ▸". The page looks again each minute, so a mark
   crossing the 24 hours folds on time. The newest turn's mark never ages out by
   the clock alone: it is where the session stands. A pitch or plan ages out
   only once the user has typed since: until then it still waits on them, as the
   sidebar says. Only the agent's marks go stale; the user's own are theirs to
   keep. Opened, a stale card is drawn muted, without Approve, with "From 35
   turns ago, may be out of date" under its header. A descendant's stale pitch
   is not listed in Needs you. Every mark has ✕, which **dismisses** it from the
   overview: the card goes, with its reviews and progress, and a note "Dismissed
   pitch v1 · Undo" stays about 8 seconds; Undo, or Put back under "N earlier",
   puts it back as it was. A card whose text has list items shows **progress**:
   "3/7 done" in its header once the agent has said any, each item drawn as done
   (✓), under way (●) or to do (○), and the agent's one-line note under the
   text.

3. **Reviews**, a line under each mark card's header: "3 reviews before v3 · 1
   since · 1 running ▸", the children started to review the draft that became
   this version and those started since, opening to each one's state and its
   report folded to one line, linked to its session. When this version has none
   and an earlier one had, "not reviewed since v2", in the waiting colour.
   Nothing when no version ever was.
4. **Assumptions**, only when the session has noted any: the judgement calls the
   agent made, each one sentence in its own words, drawn in the agent's frame
   (never as a permission card or in the user's accent). The header counts them
   ("🔒 2 locked · 3 open"). Each open one has ✓ (lock) and ✗ (reject). Lock is
   one tap. Reject shows the agent's words above the composer (never in it) and
   focuses it; the next message sent carries `rejects` on its `prompt` command,
   and goes to the agent after helm's own framing of the quote. Locked ones fold
   into a list one tap away, each with "Make it a claim…"; rejected and replaced
   ones into another.
5. **Work.** Every session below over the bus, parents before children, indented
   by generation: its state or current activity, its newest report to its parent
   folded to one line (opens in place; a failed one is open with its error), how
   many of the provider's own sub-agents it has, and its landing (its lifecycle
   line in small form, where it has one, in place of the landing and pull
   request badges). Above them, the session's own open pull requests, one row
   each: `owner/name#n` linking to GitHub, its title, and its state, checks and
   review as badges, the dot coloured by its checks (`openPulls`). Then the
   session's own provider sub-agents. A summary line counts sessions and
   landings, and Refresh looks landing up again. Each row links to its session;
   a child's "sub-agent of …" link takes the user back to the parent's overview.
6. **Needs you**, only when there is something: every held act in the family
   (permission requests, questions, `wait: true` panels), drawn with the real
   held card so it is answered in place, with "in <session> ↗" for one that is
   not this session's; a descendant whose turn ended on a question; a parked
   family, with the button that lets it go on; a failed descendant; a
   descendant's pitch the user has not decided on; a change of this session's or
   a descendant's whose CI or later stage failed, with Done. Items are helm's
   words about where to look, never drawn like a permission card.
7. **Answer, you said and latest reply**, at the bottom. The **answer**: when a
   turn ends that followed a message the user typed, its final message is that
   message's answer, drawn as a card headed "Answer to:" and the first line of
   what they typed. It stays, above the latest reply, until the user says they
   have it (Got it, the card's primary button, key `a` on the oldest card, or ✕:
   a `helm.answer.ack` event, `src/host/answer-ack.ts`), whatever later turns
   (wakes, a watcher, other sessions' messages) or later messages of the user's
   say. Answers accumulate: each message answered has its own card, oldest
   first, and Got it takes off that card alone; with two or more, Got all takes
   off every one. Seen is acknowledged too (`src/client/seen.ts`): a card, or
   the answer's message in Chat, on screen for about 3 seconds in a focused,
   visible page (its top lines are enough) acknowledges itself through the same
   command; its card stays, marked "seen", until the user leaves the session, so
   it does not vanish while read. An answer from before `UNREAD_KEPT_SINCE` that
   is older than 12 hours (`ANSWER_MAX_AGE_MS`) is no longer open, read or not:
   derived from the answer's time, not an event, so the backlog from before that
   rule cleared itself. One since then does not expire: unread stays. At most
   the newest 3 cards show; older open ones fold into "+N earlier answers".
   Those rules came from acking a day's worth of read answers one by one. **Past
   answers (N)** over them, there once any message was ever answered, even with
   every card acknowledged, opens a pager through every answer back to the
   session's first, one at a time: what the user typed, whole, and the answer (‹
   older, › newer). The host keeps only the seqs (`OverviewFold.answered`) and
   reads the words for a page of 20 when asked (`answers`,
   `HostApi.answerHistory`). Two messages sent within one turn share its final
   message, one card naming both. (Logs from before answers accumulated,
   `ANSWERS_ACCUMULATE_SINCE`, keep the old rule: a new message acknowledged the
   answers before it.) Only free text asks: words a button sent (a quick answer,
   Done, Keep here, a push back, sent with `quick` on the prompt) and a reject
   of an assumption are decisions, whose reply is the latest reply alone. A turn
   that marked its final message (pitch, plan, report) has no answer card, as
   the mark's card keeps it (a message that came in after the turn's last tool
   call does not take the mark from it: Claude answers that in a turn of its
   own); a question session, which draws no marks, has an answer card for a
   marked turn too. While the latest reply is the answer's own words, only the
   answer card is drawn. An answer that ends by asking (`asks`) has a box to
   answer it in place, unless its question stands as an "Asks you" card already;
   what is sent there is the user's message, which acknowledges it. The header
   folds the card. Only an answer the user asked to be told of (sent with the
   composer's bell, "Tell me when answered", or ⌘⇧↵: `flagged` on the prompt,
   `phase.answer.flagged`) gives the session's row a quiet "answer" chip, a 🔔
   on the card, and a quiet "answer ready" line in Needs you ("2 answers ready",
   `phase.answer.ready`, for more), until the user acknowledges it: opening the
   session does not clear it. Any other answer is on the overview alone, its
   card drawn quieter: most messages are nudges, and a line in Needs you for
   each buried the real items. (A question session's unread answer is listed
   under Answers instead.) Then the user's newest message, only until it is
   answered (while the turn that answers it runs, it shows before the reply;
   while it waits, after it). The latest reply: the newest thing the agent said,
   streaming or whole, unless a mark's card already shows it, so the same text
   is never on the screen twice. A long one is clamped to about eight lines with
   "More": the chat has it whole. While it streams, the whole of it grows to
   that height and then shows its newest lines, drawn as markdown that only
   grows (`streamableMarkdown` in `src/client/stream-markdown.ts`: an open code
   fence is closed, a table waits for its separator row, and an unclosed bold,
   code span or link on the line still arriving is held back), so nothing
   flashes half-parsed. The page repaints the overview from the open transcript
   at most every 80 ms while events arrive, not only when some other message
   happens to come.

   **A card being written.** An agent calls `mark_message` before it writes the
   message it marks, and the open transcript holds the `helm.mark.requested`
   (`pendingMarkOf` in `src/client/model.ts`). From then until the overview
   shows the mark (or the request is refused), the card is drawn at once where
   it will settle, in its own chrome, headed "pitch v3 · writing…", with the
   words streaming into it, its Approve and push back held; the version it
   replaces and the latest reply do not show those words again (`writingMark` in
   `overview-model.ts`). When the mark lands, the card settles in place.
8. **The composer**, the page's own, shared with the chat. The passages the next
   message points at sit above it as chips. Its bell, "Tell me when answered",
   flags the message (item 7). It starts as a guess from what is typed
   (`src/client/tell-me.ts`): readable rules put a message in one bucket (an
   explicit "let me know", a nudge such as "ok go ahead", a question, anything
   else), each with a prior, and every send with the bell in view adds a decayed
   count of what the user chose, so the guess learns from their corrections. The
   user's own tick always wins. The prompt records `guessed` beside `flagged`,
   so the log keeps every labelled example; the counts themselves live in the
   browser. A question session has no bell (its answers are listed their own
   way), and a reply box on a card sends its words flagged as the guess has
   them, teaching it nothing.

**Quotes and comments.** On any mark card and on the latest reply, and in the
chat on any message (the agent's, the user's own, a sub-agent's in its scope, a
bus message, helm's), the user can select words, with a mouse or a phone's
selection handles. Two actions show just below the selection (a phone's own menu
is above it):

- **Comment**, the default, opens a one-line box with the quote above it (on a
  phone at the top of the window, above the keyboard). Enter or Send sends the
  quote and what is typed to the agent at once, as one message; nothing waits
  where it could be missed. With nothing typed it says "look at this". A failed
  send keeps the box and its words.
- **Add to message** (or `q`) puts the words in the composer as a chip, to go
  with more: other chips and whatever is typed there. The box offers it too,
  with its words.

A chip shows who said the words and their first line, the whole on hover or tap,
and × removes it. Chips keep the order they were added in, and are kept per
session in the tab's drafts store (`CommentDrafts`), with the composer's text,
so a reload keeps them. A quote from a card is lit up in it (the CSS Custom
Highlight API, where the browser has it). The chips go with the next message
sent from the composer, which may be chips alone. Sent into a working session,
either message joins the running turn, as any prompt does.

PR #13's buffer of comments under each card, with its "Send N comments" button,
is gone: it was easy to miss that a comment had not been sent. A comment on a
card and a quote from the chat are the same thing, a passage with or without the
user's words, sent now or held as a chip in the one place a message is written.

**One place each.** A held act is drawn in Needs you in the overview and above
the composer in the chat, never both on one screen (the drawer's overview leaves
the open session's own held acts out). A descendant's state is its row in Work;
what it needs is in Needs you, linked to its home. The session's own pitch is
decided on its card; only a descendant's is listed in Needs you.

**A question on a page.** A session that parked on a panel it opened
(`open_panel`, then `park_until` on `panel-sent`) asks with that page. Its
decision card is the panel itself, under the goal in the overview, above the
composer in the chat and in the dashboard's Needs you, with the session's title,
how long it has waited and what it said it waits for: in the card on a wide
screen, and as a sheet opened from the card on a phone. It is drawn by that card
alone, not also among the open panels below what needs the user
(`docs/agent-panels.md`, step 7).

**Notes sessions.** A session in a notes repository (`kind: "notes"`) is a riff,
not a change to ship, so its overview leads with a **working draft** instead of
a pitch: the mark label `draft`, which its agent is told (`NOTES_INSTRUCTIONS`
in `src/host/notes.ts`) to keep rewriting, with sections Current thinking, Open
questions and Parked. The draft card has no Approve, never ages out, and says
"changed since you looked" when a newer version came since the user last had it
on screen in this browser (`draftChanged`), with "what changed since v…" as on
any mark. A pitch a notes session marks still works, but once its agent has had
a turn since, it folds under "Earlier" (`markOrder`) and no longer waits on the
user. Nor does a question or a go read from its last words: those get the unread
dot alone (`#notesQuiet` in the host). What it asks by a tool still goes to
Needs you.

**Question sessions.** A session of kind `question` (README, "Three kinds of
session") shows its agent's latest answer whole, labelled "answer", above the
reply box, whatever its agent marked: no marks, keepers or assumptions are
shown, and no lifecycle. A question read from its words gets the unread dot
alone, as for notes; the sidebar lists the unread answer under Answers.

The draft's **Open questions** list is drawn as chips (`draftQuestions`):
tapping one opens an answer box under it, and Answer sends "Re: <question> —
<answer>" as the user's message. **Keepers**: in a notes session, Keep on a
selection (beside Comment), or "keep" in an agent message's ⋯ menu, pins the
words to a Keepers list on the overview, each with copy and ✕ to unkeep. Each is
a `helm.keeper` event (`src/host/keepers.ts`), folded by `OverviewFold`; the
agent is not told.

## What the agent said

What the user hit: a turn gave its answer, called a tool, and ended on a line
about the tool. The overview kept only that line. Elsewhere a wake's words
replaced a reply nobody had read, a turn that started folded it shut, and a tall
card pushed it off the screen with nothing to say it was there. Each was its own
rule, some in the host and some in the page, and each could drop the words.

So one rule, and one place that applies it. **What the agent says on the
session's own thread stays on the overview until the user has had it on screen
or said they have it; the newest turn's words are always there; and words off
screen are announced.** The host decides (`#wordsOf` in `src/host/host.ts`); the
page draws what it is sent and drops nothing (`overviewLayout`).

- **A turn's words are all its messages**, not its final one (`turnSaid` in
  `src/host/turns.ts`): never a thought, a delta or a sub-agent's. A card shows
  the final message whole and those before it folded to their first lines
  (`earlier`). Marks and bus reports still copy the final message.
- **`answers`**: the answers to what the user typed, kept until acknowledged, as
  above, now in question sessions as well.
- **`replies`**: everything else. Each turn the user did not start (a wake, a
  watcher, another session's message, a button's words) whose words they have
  not read; the newest turn that said anything, read or not, unless an answer's
  or a mark's card shows it; and the running turn's whole messages so far. The
  page adds only the message streaming in, which it alone holds.
- **Read** is one mark per session, `read_seq` in its row: how far the user has
  read. A reply's card on screen for a few seconds (`seen.ts`), or its ✓, moves
  it to that turn (`ack-answer` on a turn that answered nothing; no event is
  logged). It is a high-water mark: reading a reply reads the unprompted ones
  before it, which is the old "a newer reply replaces it", now only once seen. A
  message the user types moves on from them too. Opening the session does not
  move it. Answers keep their own acknowledgement, so a wake never reads one.
- **Unread is never folded by a new turn.** Only a reply the user has read folds
  to "from the previous turn" while the next runs.
- **Off screen is announced**: a pill over the overview's foot ("Unread reply
  ↓") shows while an unread card is outside the view, and scrolls to it.
- Bounds: the newest 4 unread replies are sent, older ones counted
  (`earlierUnread`); the newest shows and the rest fold into one line. A
  sub-agent's words are its parent's to read: only its newest turn shows. The
  agent's own marked turn is on its mark's card, final message only.

Revisit if the earlier messages of turns turn out to be mostly narration that
nobody opens (then fold them into one line), or if a session's row should say
"unread" by this mark instead of by whether the session was opened.

## Status board

Why: a long project (several workstreams, sub-agents, pull requests, blockers)
had no structured, glanceable status. A marked plan is one flat list; a panel of
the agent's own HTML looks different every time, cannot be summed up on the
dashboard, and goes stale.

The agent keeps one with the bus tool `set_status_board` (`src/host/board.ts`):
a title, a one-line state, sections (workstreams) of items, and lists of
blockers and what is next. Each item has a state (todo, doing, blocked, waiting,
done, dropped), an optional note and owner, and optional links: a session, a
pull request (`owner/name#N`), a commit or branch, a URL. Set whole, the call
replaces the board; `updates` changes items by id, which is the cheap tick at a
milestone; `clear` takes it down. Each call is one `helm.board` event holding
the whole board as it then stands; the fold keeps the newest.

The overview composes it when a page asks (`composeBoard`), filling linked items
from what helm already has: a linked session's own status and newest report
line, and the newest summary of a linked pull request that a details or landing
lookup already brought. Nothing new is fetched from GitHub. Where the live state
disagrees with the agent's word (it says doing, the session is archived; it says
done, the PR is open), both are shown and the item is flagged. The board shows
how many of its agent's turns have ended since it was last updated, called out
once that is three or more.

It heads the overview, under the status line: workstream rows with their counts
and a bar, that open to their items (a row with work in hand opens by itself). A
marked plan stays in its own card: the two are not merged. The row's
`SessionPhase.board` carries it in a line, which the dashboard lists under
Boards ("Rollout · 14/22 done · 2 blocked"), blocked boards first.

## Lifecycle

One line per change, read left to right: **PR → CI → landed → deployed →
active**. Each stage is done (✓), pending (○, not yet) or failed (✗, red, with
its detail), and a stage that does not apply is not shown. It is worked out with
landing (`HostApi.familyLanding`, `MemberLanding.lifecycle`), on demand, never
in the log (`src/host/lifecycle.ts`), and drawn by
`src/client/lifecycle-view.ts`: large under the status line, small on each Work
row (a failed stage's detail shown, the rest on hover). On a phone it wraps.

- **PR**: the pull request whose head is the session's branch, never one the log
  merely links (an agent could name a merged one to make its work read as
  landed). Open or draft is pending, merged done, closed failed. No pull
  request, no stage.
- **CI**: that pull request's checks (`summarizeChecks`): passing, pending,
  failing. With no checks at all the repository has no CI, and no stage.
- **landed**: the pull request merged, or landing reads `landed` (the branch's
  commits are in the primary checkout). Pending while there are commits not
  landed, changes uncommitted, or an open pull request, drawn "not landed: 2
  commits, uncommitted changes". The landed commit is the merge commit gh
  reports, else the branch's head.
- **deployed, active, or any label of the user's**: per repository, checks the
  user configures in `helm.config.json` (`lifecycle`, see `src/config.ts`),
  matched by the repository's primary checkout path (`~` allowed) or the GitHub
  `owner/name` its `origin` remote names; never by a folder's name alone, which
  a directory an agent made could share. Never from a file inside the
  repository: helm runs these itself, outside any session, and a repository's
  file could make helm run anything. Each is a command run with no shell, `~`
  expanded in the program and `cwd` (relative to the repository root, default
  the root), stdin closed, stderr dropped, with only a session's stripped
  environment (`childEnv`) plus `HELM_COMMIT` (the landed commit) and
  `HELM_REPO` (the primary checkout). Exit 0 is done, 1 pending, anything else,
  a signal, a failure to start or `timeoutSeconds` (default 20, at most 60,
  since landing waits on it; then killed) is failed. A program is a bare name
  (found on PATH) or a full path, never relative. Only the program itself is
  killed on a timeout: a check that starts others should bound them itself. A
  check runs in the repository as the user would, so one that runs the
  repository's own tools there (`npm`, `make`) runs its code. The first
  non-empty line of stdout is the detail. Before landing they show pending and
  nothing runs.
- **helm itself** needs no config: its `deployed` and `active` are built in
  (`helmStages`). `active` is done when the running helm's live commit
  (`Deployer.liveCommit`, the commit started from or page-updated to) is the
  landed commit or has it (`git merge-base --is-ancestor`). `deployed` is done
  then too, or when the deployer has a commit that has it checked and on offer
  ("abc1234 ready", `active` then "waits on a restart"); pending while that one
  is checked, or not tried for a checkout with changes outside a worktree;
  failed when its checks refused it, with the first line of why. A `lifecycle`
  entry for helm's repository replaces both.

**When it runs.** With landing: when the overview is shown, when the session's
turn ends, and on Refresh. A check runs at most once per (repository, commit,
check) a minute (`CHECK_REUSE_MS`), Refresh included; two asks at once share one
run. And when the lifecycle watch looks, below.

### Watching

The one deliberate exception to "nothing polls" (`src/host/lifecycle-watch.ts`):
the user wants to hear when a change lands, ships, or breaks CI without watching
for it, and neither GitHub nor a deploy tells helm.

- **What is watched.** A session's change, or a sub-agent's (not archived, not
  sharing another's directory), that is in flight: its pull request open, or
  landed with a later configured stage not done. Enrolled when landing is looked
  up for a page, or when a turn ends and the session's log links a pull request
  (one look, then only if in flight). Never one with no pull request and no
  landing.
- **How often.** A phase sets the interval, doubling while nothing changes: CI
  running 3 → 6 minutes; pull request open, CI settled, 10 → 30; landed, waiting
  on deployed or active, 15 → 30. A look that could not ask git or GitHub backs
  off the same way. A turn of the session ending brings the next look to a few
  seconds. helm checks for due looks every 30 seconds and makes them one at a
  time.
- **When it stops.** The last stage done, the pull request closed, the session
  archived or gone, or 24 hours with nothing changed.
- **Bounds.** At most `lifecycleWatch.max` changes (20; 0 turns the watch off; a
  trial start's copy never watches). One past the cap is not watched, and is
  still shown when a page asks. `gh` is asked only for watched changes, through
  the same 30-second cache the rail uses; checks through `CHECK_REUSE_MS` and
  their own timeouts (at most 60 s each).
- **After landing, the worktree may be gone** (the usual way to land). The watch
  keeps the repository and landed commit, and runs the stages after landing
  there.

**Events.** When a watched change's furthest done stage moves forward (landed,
deployed, active, or a label of the user's), a stage after landing goes to
failed ("deployed failed: exited 2"), or its CI goes to failing or passing, helm
appends `helm.lifecycle.changed {stage, from, to, detail, commit,
pull}` to the
session's log: a record of helm's, not a provider event. Only on a real
transition: the first look at a change enrolls it and tells nothing. What the
watch last saw of each change is kept in the store (`lifecycle_watch`, a working
list, not the log), so a restart tells only what changed while it was down,
once. Several stages passed between two looks tell the furthest only. A stage
after landing that stops failing without getting further writes one with
`cleared: true` ("deployed no longer failing"), which is no notice and takes the
failure's down, so nothing stale stays in Needs you; one that gets to done is
told as done. A failure or its clearing is no progress: a check flapping between
the two does not hold off the day's stop.

**Telling the user.** The newest such event is a notice on the session
(`SessionRecord.lifecycle`), working or not, and the transcript shows it as a
helm line. Needs you and the overview follow one rule (`lifecycleNeedsYou` in
`src/client/attention.ts`): a session is listed in Needs you only for what its
overview draws a card for. So good news ("Change deployed: v1.4.2 installed",
muted) is a line on the session's row until the user opens it, and no item of
Needs you: opening it would show nothing owed. A failure ("CI failing on #34:
lint", red) puts the session in Needs you and draws a card under the overview's
Needs you, on the session's own overview and on its parent's, with Done. Opening
the session does not clear a failure: Done does (as Mark as done does), or the
change's next news (CI passing, a stage no longer failing). A CI failure counts
in the tab's title; good news does not. Sounds follow the usual rules (the mute
toggle, silence for a session watched in a focused tab): the error tone for a CI
failure, the soft done chime for landed or later, none for CI passing.

**The agent.** Not woken. An idle agent whose CI failed is told so on helm's
channel, without a turn ("CI failed on your PR #34: lint"): into its running
process as a quiet note, or with the next input that starts it.
`lifecycleWatch.tellAgent` (default on) turns it off. A working agent is not
told.

## Records

Nine event kinds, in the session's own log, append-only like every other:

- `helm.mark {label, op: "mark" | "unmark", text, source: {from, to,
  turnEnd?}, author: "agent" | "user", origin: {kind: "human", issuedBy} |
  {kind: "agent"}, supersedes, request?}`.
  `text` is helm's copy of the message when it was marked: what `spokenText`
  reads from an agent's whole message (Claude's turn result, or an assistant
  message), or what the user typed in a `helm.prompt` (`native.typed` where helm
  wrapped it). A mark never points at a delta: deltas are deleted when their
  message lands. `label` is open text, one line, at most 40 characters, kept in
  lower case; `pitch`, `plan` and `done-when` are drawn as known labels.
  Versions are the successive marks of one label. An unmark takes the label's
  current mark away; earlier versions stay in the log, and the next mark is the
  next version. `supersedes` is the seq of the mark it replaces.
- `helm.decided {mark, verdict: "approve" | "revise", note?, issuedBy}`, on the
  current mark of its label only.
- `helm.mark.dismissed {mark, dismissed, issuedBy, origin: {kind: "human",
  issuedBy}}`:
  the user took the mark at seq `mark` off their overview (`dismissed: true`, ✕)
  or put it back (`false`, Undo). The newest for a mark wins. It is the user
  tidying their view, not a decision, so it is a kind of its own and not an
  `unmark`: an unmark says "this is not the pitch" and changes what the agent's
  tools see (`mark_progress` is refused without a current mark, and a re-mark
  would be a new version), while a dismissed mark stays the label's current mark
  for the agent, its progress and decisions. The agent is not told. It hides the
  mark from the overview's cards, from a parent's Needs you, and from "Pitch to
  approve" (with any question the marked message ended on); a new version of the
  label shows again. Any of the session's own marks may be dismissed, not only
  the current one, so a dismissal that crosses a new version in flight lands on
  the version the user saw, and leaves the new one showing.
- `helm.mark.requested {label, toolUseId?}`: an agent called `mark_message`.
- `helm.mark.refused {request, label, reason}`: a request its turn could not
  settle into a mark.
- `helm.assumption {id, text, replaces?, origin: {kind: "agent"}}`: an agent's
  `note_assumption`. helm gives the id (`a1`, `a2`, … in the order noted),
  collapses the text to one line, and writes the origin. `replaces` names an
  earlier one the agent drops: that one reads as superseded from then on and
  stays in the log.
- `helm.assumption.settled {assumption, verdict: "lock" | "reject" | "ack",
  note?, issuedBy, origin: {kind: "human", issuedBy}}`:
  the user's, on an open one only; the first settles it, except that a seen one
  (`ack`) may later be locked or rejected. An `ack` comes from
  `settle-assumption` and tells the agent nothing. A lock comes from
  `settle-assumption`. A reject comes from a `prompt` with `rejects: "aN"`: helm
  checks the assumption is open before sending anything, sends the agent
  `[helm: the user rejects your assumption aN: “…”. What they want instead
  follows.]`
  and their words (or, with nothing typed, the frame alone, saying they said
  nothing more and that it should ask if it needs to know), and records the
  reject only once that has gone, with only what they typed as `note`. The
  `helm.prompt` keeps the framed text for the agent, `typed` (what claims read,
  and what the transcript shows) and `rejects`. `settle-assumption` takes
  `reject` too, for a client that has already sent its message.
- `helm.assumption.told {settled}`: the seqs of the locks helm told the agent
  of, on its own channel.
- `helm.goal {text, origin, supersedes, typed?, issuedBy?}`: the session's goal,
  one to three sentences, at most 500 characters, collapsed to one line.
  `supersedes` is the seq of the version it replaces (null for the first), so
  every version stays in the log and the newest stands. From an agent's
  `set_goal(text)`, `origin {kind: "agent"}`, whatever else it passes. From the
  user's `set-goal {sessionId, text}` command,
  `origin {kind: "human",
  issuedBy}` and `typed`, their words, which
  `owner_messages` lists and `relay` passes on as the user's ("written as this
  session's goal"); helm refuses the command from a session or from helm
  (`fromHuman`). An agent's goal is never relayable.
- `helm.goal.told {goal}`: the seq of the user's edit helm told the agent of.
- `helm.mark.progress {mark, version, done, doing, note?}`: an agent's
  `mark_progress(label, done?, doing?, note?)`, against its current mark of the
  label (`mark` its seq). The items are the list items of the mark's text, at
  every depth, numbered 1.. in document order (`markItems` in `marks.ts`, a line
  reader: the module is in programs with no Markdown library); the page ticks
  its rendered list items in the same order. The newest event for a mark wins,
  and a new version starts with none. It is refused when the label has no
  current mark, when the mark has no list items, or when a number is out of
  range; the result, and a refusal for range, lists the numbered items so the
  agent can check its numbering. An item in both lists is done.

A quote is no event of its own: it is carried on the `prompt` command as
`comments: [{mark?, seq?, quote, text}]`: `mark` the seq of the card's mark,
`seq` the event the words were selected in (the chat's message, or the latest
reply), and `text` what the user typed about it, empty for a bare quote. The
page sends no word of who said it: helm reads that, and when, from its own log
(`speakerOf` in `src/host/quotes.ts`): the agent, a sub-agent (an event under a
tool call), the user, another session, a tool's output or helm. helm sends the
agent its framing first,
`[helm: the user points you at 2 passages of this session, as helm copied them, with "> " before every line of each. helm names who said each and when. Only the unmarked lines after a passage are what the user typed now.]`,
then for each `Passage N, your words, 5 minutes ago:` (or
`the user's own earlier words`, `a sub-agent's words`, …), the quote with every
line marked `>` (so nothing in it can pass for helm's words or the user's), and
`The user's comment on it:` with what they typed, if anything; then what the
user wrote besides, or, with nothing typed at all, that they wrote nothing
besides. A comment naming a `mark` is refused unless that mark is this session's
and of the agent's words; a `seq` helm cannot find is sent as words of the
session without a speaker. The `helm.prompt` keeps that text for the agent;
`typed`, only what the user typed now (each comment's text, then the message);
`said`, the message alone; and `comments`, the quotes with `by` and `at`, kept
apart from the user's words. The transcript draws the quotes in italics above
the user's words, with who said each on hover.

**Goal.** The agent is told to set it early with `set_goal`, to update it when
the scope changes and not for progress, and to re-read it before ending a turn.
The user's edit is told to the agent once, as a lock is: a quiet note on helm's
channel (`origin {kind: "system", reason: "goal-changed"}`) into a running
process, "The user changed this session's goal to: “…”", or, for one not
running, in helm's framing ahead of the input that next starts it; the log
records it (`helm.goal.told`). A provider that takes no quiet input (Codex,
Antigravity) is told in helm's framing ahead of its next input, live or not, so
a restart tells it once. An agent's later `set_goal` may refine it, and the card
then says the agent updated it. helm puts the goal before an agent's input again
only where it may have lost the thread: when the input resumes a process that
was not running (after a restart or an idle release), when it is a `park_until`
wake, and at the top of the record a moved session's agent starts from
(`handoffPrompt`). Never on an ordinary turn. Inside helm's framing the goal's
brackets and curly quotes are made plain, so it cannot close the frame or open
one of its own.

**Assumptions.** Each is open, locked, rejected, acknowledged or superseded
(replaced by a later one; a rejected one the agent replaced reads as superseded,
with its reject kept). Acknowledged is the user's "Seen": no opinion, so it no
longer counts as open (nor in the sidebar's "N assumptions open"), and sits in a
"Seen (N)" fold where it can still be locked or rejected; the agent is told
nothing of it. An agent may replace an open, acknowledged or rejected one, never
a locked or already replaced one. A lock tells the agent, in a quiet note on
helm's channel (`origin {kind: "system", reason: "assumption-locked"}`, never
the user's input, starting no turn): "The user locked your assumption a2: “…”
Hold to it. If one must change, ask the user." Only a running process takes a
quiet note: one that is not running is told in helm's framing ahead of the input
that next starts it (`[helm: The user locked …]`), so it knows before that
turn's work; the logged prompt stays as the user typed it. What was told is
logged, so a restart tells the rest and nothing twice. A reject tells the agent
nothing of its own: the user's message is what it is told.

On the overview an open one offers **🔒 Lock it** and **No, instead…**. The
second opens a box under it ("What should it be instead?"): Reject and send (⌘↩)
sends at once a `prompt` with `rejects`, whatever was typed, even nothing;
Cancel (Esc) closes it. A settled one says what was done: "locked · the agent
holds to it", or "rejected · you told the agent:" with the words.

A review is no event of its own: the spawn's `helm.bus.sent` (type `spawn`, in
the parent's log) carries `reviews {label, version, mark?}`, the label of the
parent's marks the child was started to review, with the label's version and
current mark at the spawn (0 and none before the first).

**How a review is linked.** `spawn_session(reviews: label)` is never refused for
want of a mark: an agent's workflow is to draft, have the draft attacked,
revise, and only then pitch. Which version a review is of is read from the log's
order, by the spawn's seq among the label's marks: one spawned after vN and
before v(N+1) informed v(N+1) ("before"); one spawned after the newest version
reviews it ("since"), until a next version is marked, which it then informed;
one before the first mark is before v1. A mark asked for in the running turn
blocks nothing. The label is read as an agent's mark keeps it (NFKC, lower
case), and recorded as the newest mark that reads alike stores it, so a review
shows on one card. The bus system prompt tells the agent to spawn reviewers of a
draft with `reviews: "pitch"` before it pitches. A reviewer may be of any
provider: only the parent needs the bus.

**How an agent's mark settles.** `mark_message(label)` (in `bus.ts`) only
records the request: the turn's final message is not said yet. The request is
settled by the first of the session's own turn ends or cuts after it (a
`result`, a `helm.error`, a stop, a restart's `helm.note`, or a `helm.moved`),
read from the log alone: a successful `result` gives a `helm.mark` with
`origin {kind: "agent"}`, author "agent", `request` the request's seq, and as
text what the result carries, else the last whole message the agent said in that
turn; an error, a cut or a turn that said nothing gives `helm.mark.refused`.
Settling runs at each turn end, when the session stops working, and at start
(`recover`), and is one synchronous step that skips a request already named by a
mark or refusal: so a turn end logged while helm was down is settled at the next
start, once, and whenever it runs it settles the same way. Several requests in
one turn each settle. The bus system prompt tells every Claude session to call
it in the turn whose final message is a pitch, plan or report for the user's
decision, before writing that message, and not on routine replies; the
orchestrator's instructions say so too. Codex and Antigravity sessions have no
bus tools and make no marks; their overview shows the latest reply.

## What each part reads

The host keeps an `OverviewFold` per session (`src/host/overview.ts`), fed from
its single append path (`#append` and `#appendAll`, as the activity and context
folds are), and made from the log the first time a page asks, after a restart
included. It reads only the kinds it needs (`store.eventsOfKinds`, a page at a
time): marks, decisions, turn ends, prompts, the bus's sent reports, parked and
refilled, from the whole log; tool calls and results only since the newest turn
end.

- **Marks and decisions**: the `helm.mark` and `helm.decided` events.
- **Reviews**: the session's own spawns with `reviews`, placed among the label's
  marks by seq; each reviewer's state from its record and its report from its
  own fold, as a Work row has them. `sessionOverview` looks each reviewer up by
  id, wherever it is now.
- **Goal**: the two `helm.goal` kinds, in a `GoalFold` inside the session's fold
  (`src/host/goal.ts`): the newest version, the one before it, and which of the
  user's edits the agent was told. The row's tooltip reads it from the session's
  `phase.goal`; a Work row from its member's `goal`.
- **Assumptions**: the three `helm.assumption` kinds, in an `AssumptionFold`
  inside the session's fold (`src/host/assumptions.ts`). Only the session's own:
  a descendant's are on its own overview, and an archived one's nowhere but its
  own page.
- **N turns ago**: the session's own turn ends (`result`, `helm.error`, not a
  sub-agent's) after the one that closed the marked message's turn. One exchange
  with the user is one turn; a prompt is not counted apart from the turn it
  starts.
- **Latest reply**: the final message of the newest turn that said something,
  read on demand by `turnSpoken` (`src/host/turns.ts`): what the turn end
  carries, else the last whole message the agent said in that turn. A turn that
  said nothing (an error before a word, a stop) is passed over, up to 20 turns
  back. Cached per turn end.
- **Activity**: the newest tool call still open in the session's own thread.
  Claude's calls are blocks of an assistant message and close with a
  `tool_result` block; Codex's and ACP's are `tool_use` and `tool_result`
  events. A turn end closes them all.
- **Family**: bus children by `parentId`, at any depth; each one's status from
  its record, its report from the newest `helm.bus.sent` of type `report` in its
  own log; native sub-agents from `tasks.ts`, as the sidebar has them.
- **Parked**: the family head's newest `helm.bus.parked` after its newest
  `helm.bus.refilled`.
- **Held acts and questions**: what the page already holds for every session.
- **Landing**, on demand, never in the log (`src/host/landing.ts`, through
  `HostApi.familyLanding`): per directory, `uncommitted` (changes in the
  worktree), `committed` (commits the primary checkout's HEAD does not have),
  `landed` (none, and its reflog has a commit made on the branch), `nothing`, or
  `shared` (the primary checkout itself, or a directory another session of the
  family already accounts for). Pull requests come from `pulls.ts`, as the
  details rail has them. Reused for 30 seconds unless refreshed; asked when the
  overview is shown, when the session's turn ends, and on Refresh.

`HostApi.sessionOverview(id)` puts the folds of the session and everything below
it together (`composeOverview`). The host announces a change with an `overview`
notification naming the session and every session above it, coalesced per tick;
the server sends the new overview to each page whose open session is among them,
and with every `open`. Git and GitHub stay behind the `landing` request.

**The sidebar's phase chip** reads the same fold, so the sidebar fetches no
overview. Each session's record carries `phase` (`phaseFacts`): its current
pitch's version and whether it is decided, its open assumptions, its current
plan's progress while items are left, and, from the newest family landing
already cached (never looked up for this), its pull request's CI and the
furthest of landed, deployed and active, with when that was looked up. The host
pushes the record again whenever the fold's change alters it (compared with what
it last pushed), and when a landing is looked up. `phaseChip`
(`src/client/phase.ts`) picks one chip by precedence: a need of the user's
(unless the row already shows one), CI failing, plan, CI running, lifecycle, a
pitch not decided. Stale while no overview of its family has been opened: CI and
lifecycle then show what was last seen (CI for ten minutes at most, and only on
an open pull request), or nothing after a restart. A page that subscribes resets
what was last pushed, so it is sent the next change.

A moved session's record (`handoff.ts`) opens with its current marks, each
labelled with whose words they are and the user's decision, before the session
record.

## Authority

- A user's mark and a decision come only from a command of the web half
  (`mark-message`, `decide`), whose `issuedBy` the server fills in from the
  authenticated login, and the host refuses either from helm itself or from a
  session (`fromHuman` in `bus.ts`). No bus tool writes a decision.
- A dismissal and its undo come only from the web half's `dismiss-mark` command,
  refused from helm or a session (`fromHuman`), on a `helm.mark` of the session
  named. No bus tool dismisses, and nothing tells the agent: what the user hides
  from their own view is not a message to it.
- An agent marks only through `mark_message`, which takes nothing but a label:
  helm writes the origin (`{kind: "agent"}`), the session (the caller) and the
  text (its own turn's final message). It cannot write a mark of the user's,
  mark another session's message, or approve its own pitch.
- `done-when` marks only a `helm.prompt` the user typed (`humanTyped`): never an
  agent's message, helm's own prompt or a bus message. `mark_message` refuses
  it.
- Only a session's own messages are marked, never a provider sub-agent's.
- A decision is on the current mark of its label, in the same session; one on a
  version since replaced is refused.
- Approve records the decision and tells the agent: in the same transaction helm
  writes a `helm.prompt` with origin `{kind: "system", reason:
  "approved"}`
  and `issuedBy: "helm"` ("[From helm, not the user] The user approved your
  pitch v2.", and the user's note if they gave one), drawn as helm's words,
  never as the user's. It is given like any input (`#give`): it joins a running
  turn, or starts one. Only `#decide` writes that reason, after a decision of
  the user's; no bus tool reaches it. A second approval of the same mark records
  a decision and tells nothing, unless the user pushed back on it in between. A
  session archived, held for usage credits, or a claims session gets the record
  only. A restart between the write and the agent answering resumes the session
  with the note once, as any of helm's own words (`#resumeInterrupted`), so it
  needs no ledger of its own. In a child, the turn the note drives counts as the
  user's: it is not reported to the parent, a parent's message waits for it to
  end and cannot stop it, as with a turn the user typed, and `list_sessions`
  counts the note as the user speaking there. `read_session` does not show the
  note's text, since it may hold the user's words.
- Words sent from a pitch's card carry the decision (`PromptCommand.decides`):
  helm checks and writes the `helm.decided` first, then gives the words behind
  its own frame: "[From helm, not the user] The user approved your pitch v2. …
  The notes they gave with it follow." or "… The user pushed back on your pitch
  v2, from its card: it is NOT approved. …". A version replaced meanwhile
  refuses the command, nothing is sent, and the words stay in the box.
- While a pitch or plan the agent marked waits (its label's current version,
  undecided, not dismissed, not stale), every other message of the user's goes
  with helm's line "(Your pitch v2 still waits on the user's decision on its
  card: this message does not approve it, …)". It keeps waiting across those
  replies, as an Approve card does: only a decision, a dismissal or Done ends
  it, or, for Needs you, a question the agent asked since, which comes first.
  The agent guidance says the same: only helm's note approves a mark.
- An agent notes assumptions only through `note_assumption`, which takes text
  and `replaces`: helm writes the id, the origin and the session (the caller).
  No bus tool settles one; `settle-assumption` comes only from the web half and
  is refused from helm or a session (`fromHuman`). `replaces` of a locked one is
  refused, telling the agent to ask the user.
- A lock's note to the agent is helm's (`system` origin), not the user's: no
  steer is read from it, and claims never count it. Rejecting sends the user's
  own message, which is theirs as any message is.
- Progress is the agent's word on its own mark: `mark_progress` takes only a
  label and numbers, and is checked against the caller's own current mark, of
  the agent's own words (not a prompt of the user's that they marked). It cannot
  reach another session's marks, a mark's text or a decision.
- A quote is never what the user typed, even a quote of their own earlier words:
  helm frames it with who said it, from its log, and keeps it out of `typed`, so
  claims capture, a relay of the user's words (`owner_messages`), and the user's
  mark of the prompt all read only what the user typed now. A message of chips
  alone has empty `typed`: `owner_messages` does not list it and a relay of it
  is refused. The page never puts a quote in the composer's text box, only in a
  chip. On the overview only the text of a card is selectable (not its header or
  the redline), and only on a mark of the agent's words or the latest reply; in
  the chat, the text of one message.
- "Make it a claim…" never puts the agent's words in claims' add box: a claim
  added from the page is held as typed by the user (`owner`), so the words go
  beside an empty box and the user writes the claim (claims rule 1).
- As everywhere in helm, a process that can read the local key can send these
  commands as the user (see the README's Permissions debt).

## Provisional defaults

Chosen to keep going, not decided by the user. Change any of them freely.

- The fold is kept per session, and a family's overview is put together when
  asked, rather than one fold per family root: a family is a dozen sessions at
  most, and a session's share then needs no rebuilding when it is detached or
  its parent archived.
- The overview is the default view for every session, the orchestrator and a
  `claims` session included.
- A user's prompt may carry any label; `done-when` only a user's prompt. An
  agent's message may carry any label but `done-when`, whoever marks it.
- An agent's mark is of its turn's final message, however many it asked for in
  that turn; several requests of one label in one turn make as many versions.
- A turn that was stopped, cut by a restart, moved, or ended in error refuses
  the marks asked for in it, rather than marking what the next turn says.
- If the user or the bus sends a message into a turn after the agent asked for a
  mark, the turn's last words answer that message, not the request: the mark
  takes the last message the agent said between the request and that message,
  and is refused if there was none.
- A label that reads as `done-when` ("done when", "done_when", other dashes,
  full width) is refused from an agent as `done-when` itself.
- The agent's mark of a label replaces the user's, and the user's the agent's:
  the newest wins, as between two of the user's.
- Labels are kept in lower case, so "Pitch" and "pitch" are one label.
- Unmarking does not restart the version count.
- Any decision folds a mark, approve or push back; only the pitch's card offers
  them. A push back's "N turns ago" counts the session's turn ends since it,
  "just now" before the first.
- Undo lasts as long as the note (about 8 seconds) and is the page's alone: a
  reload loses the way back to a dismissed mark until its label's next version.
  Nothing on the page lists dismissed marks.
- Dismissing does not unpark a session or count as a reply: it records the view,
  and the session's next turn starts as it would have.
- A decision with words is recorded before the message goes; one refused (a
  replaced version) records and sends nothing, and the words stay for the next
  try.
- A session whose turn was cut off without a turn end (a restart) shows the
  activity it had open until its next turn ends; the status line shows activity
  only while the session is working or waiting.
- "Landed" is read from the branch's reflog: a commit made on it, and nothing
  the primary checkout's HEAD lacks. A branch whose commits were made elsewhere,
  or whose reflog expired, reads as `nothing` once merged; one merged on GitHub
  by squash or rebase stays "N commits not landed". The target is whatever the
  primary checkout has checked out.
- An archived descendant, and everything under it, is left out of the overview:
  not in Work, the counts, Needs you or landing. The user put it away; its own
  page still shows it.
- Landing is looked up for every session of the family that is not archived, on
  each ask, one git lookup per distinct directory, and `gh` per session.
- Pull request badges show two per row at most.
- A review spawned while a version is current shows as "since" it, and moves to
  "before" the next version once one is marked: a reviewer started after a pitch
  is read as informing the revision.
- A reviewer's state: running while it works or waits, failed on an error or a
  failed report, done once it has reported, else idle. Its report is its newest
  to its parent, so a reviewer given more work later shows that.
- A reviewer the user took over (detached) still counts: it did review that
  version. An archived one does not, on this version or an earlier. A detached
  one's state is its own as it is now, the user's turns included, and its report
  the last it sent before; the host keeps which cards each reviewer is on, so
  its changes still reach them.
- A review binds by the mark's seq, not the marked message's: a reviewer spawned
  in a turn whose mark is then refused reads as "since" the current version,
  until the next is marked; one spawned before the user marks an older message
  reads as "before" that version.
- "not reviewed since v2" names the newest earlier version with a reviewer left
  before it.
- A review is linked only by `spawn_session`; a child cannot be made a reviewer
  after it starts, nor the user mark one.
- An assumption is at most 300 characters, and at most 20 may be open per
  session; beyond either the tool refuses, saying why. Replacing an open one
  keeps the count.
- Ids are `a1`, `a2`, … per session, so the agent and the user can name one.
- A lock is not undone from the page; an agent that needs one changed asks the
  user, who says so in a message.
- A reject's note is only what the user typed; the quote is helm's framing.
- A reject whose assumption the agent replaced while the message was in flight
  is not recorded; the message itself still went.
- Locks are told at least once: a crash between telling and logging it tells it
  again after the restart.
- Rejecting and pushing back are one at a time: starting either clears the
  other, so one message answers one thing.
- A descendant's open assumptions are not listed in Needs you; they are on its
  own overview.
- Progress items are list items only: a plan written as paragraphs or headings
  has none, and `mark_progress` says to write it as a list. A list inside raw
  HTML is not counted by helm but is by the page.
- `mark_progress` replaces the agent's last word for the version whole: it gives
  every item done so far, not the change.
- Items are drawn as done, under way or to do only once the agent has said any
  progress on that version; until then the text is drawn as written. When the
  page's rendered list items do not number as helm's do (a list in raw HTML),
  the count shows and the items are not drawn.
- A long latest reply is clamped at about eight lines or 700 characters.
- Chips are kept per session in the tab, like every draft: another tab or device
  does not see them. A quote is cut at 4000 characters, and a message carries at
  most 50.
- A selection must lie within one card or one message; one across two offers
  nothing.
- A quote whose card's text changed (a new version) is still sent; it is only
  not lit up. Once sent, every quote is recorded with the seq of the message it
  came from (a mark's, its message), and the chat lights the words up there,
  more faintly than a quote being written; clicking the quote in the user's sent
  message scrolls to them. Matched by text in that message, or in the few before
  it, and only among the messages the chat has loaded.
- The page sends the words as the browser selected them, from the rendered text:
  Markdown's marks are gone, and helm does not check the words against the
  event, only names who said it.
- On a phone Comment and Add to message sit low in the window, above the
  composer, away from the selection's handles and the phone's own menu; they
  stay 1.5 seconds after the selection is cleared, so a tap lands.
- The user's override is a "⋯" menu on a transcript message, shown on hover, and
  faintly on touch. It offers pitch, plan, report and a typed label, and
  `done-when` on the user's own messages. The overview has no marking control.

- Lifecycle: helm's own `active` is the running process. Every open page reloads
  onto a new version by itself, and which have not yet is not tracked.
- Lifecycle checks are reused for a minute even on Refresh, so a deploy that
  just finished may take up to a minute to show.
- A stage's detail is its first line of stdout, at most 120 characters; stderr
  is dropped.
- The change's pull request is the newest on the session's branch; a detached
  HEAD has none.

## Not done

- **Lifecycle beyond one commit**: a change that landed as several pull requests
  follows only one.
- **Lifecycle watch gaps**: a page-only update of helm itself is seen at the
  next scheduled look, not at once; a CI note waiting for a stopped agent's next
  input is forgotten on restart.
- **Reviews of a label never marked.** A reviewer spawned with a label the
  session never marks is shown nowhere yet, not even in Work as a reviewer.
- **Assumptions.** `note_assumption` for an agent to record one, and lock and
  reject for the user, shown under the pitch.
- **Reviews.** A slot for adversarial reviews of the pitch, and `reviews:` on
  `spawn_session` to say a child is one, so its report lands there.
- **Done-when progress**: reading the work against what done was said to be.
- **Who is driving.** A child the user typed to would show "you're driving";
  nothing records that yet.
- Paging a large family, and landing for a session whose directory is a
  subdirectory of a worktree (it is read as that worktree's).
