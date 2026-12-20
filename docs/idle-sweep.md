# The idle sweep

## Why

Sessions that finished, or stalled, stay in the sidebar until someone archives
them. Agents ask to be archived and nobody clicks; a question gets answered and
read; a pull request merges and the session that opened it sits there. Over
weeks the list fills with zombies, and the sessions that matter are harder to
see. The user's words: "we shouldn't have zombie threads just accumulate in the
list without bound over time". Some of them have more work to do, some need the
user, most are done.

## What it does

About once a day (and from the header's ⋯, **Tidy idle sessions**), helm looks
at sessions that have sat idle for a day or more and decides what to do with
each. Code is `src/host/idle-sweep.ts`; helm's side of it is `#makeIdleSweep` in
`src/host/host.ts`.

1. **Who is looked at.** The unit is the family: a root and every session below
   it. A family is looked at only when none of it is at work, waiting on a
   `park_until` or the user (`waiting_on_user`, an unsent draft, an approval),
   holding a permission or usage-credit question, parked until a time or set to
   be wrapped up, or touched, by anyone, within `afterHours`. The orchestrator
   is never looked at, and each session it started heads a family of its own
   here, since the orchestrator is always busy. A session whose log has not
   moved since the sweep's or the user's last word on it is not looked at again,
   so Undo and Keep stick and nothing is judged twice for nothing.
2. **Cheap facts first.** For each, helm gathers its goal and last words, its
   pull requests and the archive gate (`archive-gate.ts`), what `archive_child`
   checks before archiving (uncommitted files, work running, undelivered
   messages, a sub-agent at work), and its live sub-sessions. Rules alone
   archive a session that asked to be archived, a question answered and read,
   and code whose pull requests all merged or closed, when each is clean and the
   gate passes.
3. **One judgement for the rest.** Up to 25 sessions go to one tool-less call on
   Haiku, on an everyday account that is not blocked, not on pace to be, and not
   on usage credits (the router's choice, `#rankerProfile`). It gives each one
   verdict: **archive** (done), **nudge** (clear work it can finish alone),
   **ask** (it needs the user, one line saying what) or **leave** (why). The
   agents' words are fenced as data. With no account free, the rules still run
   and the rest wait for the next sweep.
4. **Applying it.** helm archives only what the gate passes (and where the gate
   cannot read the pull requests, that counts as a refusal: nobody is watching),
   what is done and clean, and is neither a notes session nor an open decision
   of the user's (those the judge cannot archive). A parent is archived only
   with every live session below it archived in the same sweep. At most 30
   archives a sweep. A nudge goes only to a top-level session (a child's would
   wake its parent), once per session ever, on an account that can take the
   turn. Anything else helm would have done becomes an ask.
5. **One item in Needs you.** "2 need you · tidied 4": what needs the user
   leads. Opened, the asks come first, each marked in the attention colour with
   its line, a link, **Archive anyway** and **Keep**; what it archived (each
   with **Undo**) and nudged folds below under one quiet "Archived 4 · show",
   one muted line each. Only the asks make it wait on the user (the tab's count,
   the chime); **Clear** puts it away, leaving any unanswered ask until that
   session moves. Each sweep's rows replace the last one's, and an ask still
   open stays.

Every decision, the sweep's and the user's on it, is a `helm.idle-sweep` event
in the session's log, shown as a quiet note. An archive is the ordinary one, so
the worktree is reaped only if that loses nothing (`reap.ts`), and is made again
if the session is spoken to.

## When it holds

Not by itself during quiet (a demo or a low battery) or a drain before a
restart; the first sweep after a start waits 30 minutes. **Tidy idle sessions**
runs it during quiet, as the user asked, but not during a drain.

## Config

```json
"idleSweep": { "enabled": true, "afterHours": 24 }
```

Off in a trial start.

## Not yet

- The cheapest account is the router's; it does not yet prefer quota that would
  go unused at a reset (`spare.ts`).
- Codex and Antigravity sessions are swept and nudged like Claude's, but the
  judge itself runs on Claude.
