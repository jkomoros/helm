# Intentions (experiment)

Status: experiment, 2026-12-16. Off unless turned on, per browser, in the
sidebar's ⋯ menu: **Intentions (experiment)**. It may be undone.

## Why

Coding agents are built around a chat with the user directing them. The user
wants to stop orchestrating: say what they want achieved, add context on how
when it matters, and on each visit see what has happened, what waits on them and
the current pitch, diving into the chat only when they want to. This lines up
with the wants engine, being renamed intentions, which agents swarm on as things
change; helm's intentions may later be real intentions in Tool.

## The model: no new record

An **intention is a family's root session**. Its words are the session's goal
(`set_goal`, which the steward sets first, as a restatement with a done-when);
the work on it is the family below; its pitch, plan and report are the root's
marks. Where it stands is worked out from what helm already knows, never stored.
A second record above sessions was drafted and rejected: it needed a rule for
merging marks across successive stewards, an overview spanning several roots,
and an archive that would hide running workers. Moving a session already gives a
steward a fresh agent while keeping helm's id, log and children, so the
intention outlives any one agent's context. A record of its own waits until an
intention must exist with no session behind it (a standing intention), which is
also when it would move to Tool.

Waking on change is helm's already: `park_until` (CI green, a merge, a landing,
a time, another session) and the red-CI watcher.

## What the switch changes

All of it is in the page (`src/client/intentions.ts`), apart from one small host
record.

- **New intention.** The form asks **What do you want?** and **How** (optional).
  The directory stays in view; template, agent, model and permissions fold under
  Advanced. The first prompt is the want, with the how under it. The system
  prompt is the steward's brief (`STEWARD_BRIEF`: restate with `set_goal`;
  research, critique, pitch and wait; once approved carry it through without
  checking in; batch questions; park rather than poll; end each turn with a
  report readable cold), then any system prompt of the user's.
- **Since you last looked**, at the top of a root session's overview, under the
  goal: new marks and the user's decisions on them, a changed goal, open
  assumptions noted, sub-sessions started, reported and failed, each with how
  long ago and a link to the session it happened in. It is folded in the page
  from the overview the host already sends. It starts from the visit before this
  one: the page sends `visit` at most once a minute while a session is open and
  in sight, and the host keeps `visit_at` and `visit_from` on the session
  (`Store.recordVisit`); looks less than 30 minutes apart are one visit.
- **The sidebar** lists root sessions by where their intention stands, not by
  repository: **Moving** (it or something below works, or it waits on something
  other than the user), **Open**, **Stalled** (nothing for three days), **Done**
  (landed or further, or it asked to be archived). Needs you is above, as
  always.

Off, none of this shows and no `visit` is sent. The two columns stay, unused.

## To undo

Revert the pull request. The `visit_at` and `visit_from` columns may be left in
the database; nothing else reads them.

## Not built

- A one-tap **Fresh context** for the steward (the account picker's move does it
  by hand today).
- Comparing each new pitch against the original want, to catch drift.
- A soft limit on intentions building at once.
- The feedback orchestrator stays one session serving many wants.
