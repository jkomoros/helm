# Usage-limit stops: pause, resume, and no new work into the limit

The user's ask: a session whose turn a provider's usage limit cut off should not
just sit stopped. helm resumes it once the limit resets, and stops starting new
work on an account that is blocked. The account being blocked, and when it
lifts, must be plain on the page.

## Recognising a stop

When a turn ends (a session goes idle or to error), helm reads the errors it
ended on (`turnErrorText`, `src/host/limit-stop.ts`): Claude's error result,
Codex's failed turn or `error` notification, ACP's error reply, helm's own
`helm.error`. `parseLimitStop` says whether one is a usage limit's ("usage
limit", "rate limit", "hit your limit", "5-hour/weekly limit", "quota reached",
`usageLimitExceeded`, `RESOURCE_EXHAUSTED`; never a context limit), and reads
the reset if it is given: `Resets in 2h20m13s`, `try again in 3 days 1 hour`,
`resets 3pm (Europe/London)`, `try again at 3:04 PM`, a trailing `|<epoch>`.

Gemini's CLI does not report its limit as an error: it ends the turn normally,
its last words being "⚠ Individual quota reached … Resets in 2h21m55s."
(`limitNoticeText`). A turn's last words that start with that warning sign and
are short count as the error would. A reset given as a span counts from when the
words were logged.

At startup helm looks once at every idle or errored session with no wait, past
its last prompt and wait, so a stop logged before helm recognised it (under an
older helm, or one it missed) is paused as a fresh one is. A reset already past
resumes it two minutes on. A session paused since, resumed, cancelled or spoken
to is left alone, so a second restart does nothing new. A paused session waits
on its own, not on the user, so it is out of Needs you.

## Pausing and resuming

The resume time (`resumeAt`) is the reset the error gave, else the latest reset
of the account's refusing windows, else a backoff of 30 minutes that doubles
with each stop in a row, up to 4 hours. Two minutes are added after a known
reset.

The pause is a wait of helm's own (docs/self-park.md) with one `time` condition
and a `limit` field on its `helm.wait` event, so it lives in the session's log
and survives a restart. It replaces any wait the agent had. Its wake is the
carry-on prompt ("Your last turn was cut off by <provider>'s usage limit, which
has now reset. Carry on where you stopped."), given as any wake: not into a
running turn, not while the family is throttled or held for usage credits.

- The session's account does not change: the wake goes to the same session.
- A message from the user ends the pause and resumes it at once, as any wait.
- **Resume now** wakes it now; **Don't resume** ends the pause. The sidebar row
  reads "Paused by usage limit · resumes ~12:02p".

## Resuming a few at a time

Every session a limit stopped on an account falls due at the same moment, its
reset. Resuming them all at once would spend the new window in a stampede and
stop them again. So when pauses fall due, each account lets them go a few at a
time (`src/host/resume-queue.ts`, `limitGate` in the wait watch):

- At most `limitResume.concurrent` (2) of the ones it let go work at once; when
  one's turn ends, the next goes. One more goes `limitResume.spacingMinutes` (3)
  after the last even if both still work, so long turns do not stall it.
- The order: the user's order for the account (below), then the user's own
  sessions before sub-agents, then the oldest stop first.
- Before each, the account is looked at: while it is blocked again, or on pace
  to hit its 5-hour limit (docs/quota-forecast.md), the rest are held, and go
  once that clears.
- The rest stay paused: their row reads "Paused by usage limit · queued #3" ("·
  held" while the account holds them). A message from the user, **Resume now**
  and **Don't resume** act at once, as before. A pause held past its deadline (a
  day after the reset) asks the user, as any wait.

**Resume all now**, over an account's open queue, is the user's word that its
limits are refilled (a reset used in the provider's own CLI): its pauses fall
due now, through the same gate. A reset helm spends itself does the same
(docs/limit-resets.md).

### The queue under Usage

Under each account's usage, while sessions are paused there, a muted line reads
"Resuming at 12:03p · 5 sessions" ("Resuming · 3 queued" once due, amber "·
held" while the account holds them). It opens to the list in the order they
resume, with ↑ and ↓ to move one and ✕ for Don't resume. The moves are the wait
command's `up`, `down` and `first`. Each pause's place is on its wait as
`limit.place`.

The queue's state (the user's order, the ranker's, the sessions let go whose
turn has not ended, when the last went) is kept in the store's `resume_queues`
table, one row per account, so a restart keeps it. It is cleared when the
account's queue empties, so the next limit's queue starts afresh.

### An agent ranks a long queue

The user's ask: when more than a few sessions will resume at a reset, an agent
should look at them (what each is doing, what the user said, what blocks what)
and propose which matter most (`src/host/resume-rank.ts`).

- When an account's queue holds more than `limitResume.rankAbove` (3) paused
  sessions, helm starts one ranker for it, once per queue: two minutes after the
  newest stop (the burst has settled), or sooner if the reset is nearer.
- It runs on an everyday Claude account that is signed in, not blocked, not on
  pace to hit its 5-hour limit and not spending usage credits, the default one
  first, never a reserve or paused one; on `limitResume.rankerModel` (`haiku`).
  If there is none, no ranker runs yet and the default order stands; it is tried
  again each tick, until the queue empties.
- It is told, per session: its title, repository, when it stopped, its parent or
  its sub-agents in the queue, its goal, its newest marked pitch, plan or
  report, the user's last three prompts to it and its own last words; and the
  user's standing preferences (the claims that reach the user's first session in
  the queue). Each part is cut short, so the brief stays small.
- Like the claims gardener, it is a call with no tools, archived from the start
  (role `claims`), so it is never in the sidebar or Needs you. It answers with
  JSON: `{"order":[{"id","reason"}]}`. Ids it leaves out follow in the default
  order; ids not in the queue are ignored.
- Its order becomes the queue's unless the user has moved one by hand, before or
  after: the user's order always wins. The list's head adds "· ranked by agent"
  while the ranker's order stands, and each ranked row shows its reason in a
  muted line beneath the title (in full on hover). ↑ ↓ ✕ work as before.

## The account is blocked

The stop is also recorded as a refusing window of its own, `limit_stop`, reset
at the limit's reset, beside the provider's windows. `blockedUntil`
(`src/client/usage.ts`) reads an account as blocked while any window refuses
with a reset still to come (one model's own limit aside), until the latest such
reset. A turn on that account that runs to its end clears the `limit_stop`
window.

- `chooseProfile` never picks a blocked account.
- A bus child on a provider whose every everyday account is blocked is refused:
  "all Gemini accounts are at their usage limit until ~12:02; use another
  provider or wait." Refusing was simpler than holding the child: the agent can
  pick another provider at once, and a held start would need its own timer.
- The user's own new session still goes where they choose.

## On the page

- A blocked account's usage row says "blocked · lifts 12:02p" in the alert
  colour in place of its reset, its bar dimmed and striped; the hover says which
  window blocks it and until when.
- The Usage head says "⛔ Gemini blocked until 12:02p" ahead of the forecast,
  when every account of a provider is blocked.
- The new-session form's provider switch says "blocked · lifts 12:02p".
