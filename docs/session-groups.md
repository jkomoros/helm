# Session groups: pins, groups, quota targets, batch starts

Status: approved and built (`src/host/teams.ts`, `src/host/spare-offer.ts`), but
for the pace line in `helm_status`.

## Why

The user asked for helm to come to them when an account has quota that would go
unused at its reset ("this account has extra quota, here's some stuff we could
kick off on it"). Then they asked for more. The sessions it starts should all
run on that one account, unlike the usual least-used placement. They should pace
themselves together to use about 95% of it by the reset. Each should be marked
either "keep going after the reset" or "only as a bonus". And: "it's not a MODE,
it's a suite of small things for sessions that allows this whole behavior in a
group."

So this is four small primitives, each useful on its own, with the spare-quota
offer as a thin layer on top (`docs/spare-quota.md` §3½). The existing
spare-quota run (§5, a spender session that picks work) stays for the automatic
switch. The offer does not use it: there the user did the picking, so an agent
that picks again would only spend quota on choosing.

Each is kept on a **root** session and read through the root, as the spare-quota
run is: a family follows its root, and a change to the root (the user flips a
member from bonus to keep-going) reaches every session under it. Each is set by
the user; an agent only inherits them, by spawning.

The word "group" is already helm's for the sidebar's projects, so the code calls
the third one a **team**.

## 1. Pin: a family stays on one account

`pin` on a root: `{ profile, until }`.

- While pinned, every session the family starts runs on `profile`, not the
  least-used everyday account (`#startProfile`). A pinned spawn into an account
  that is at its limit, signed out or paused is refused with a clear message:
  the family waits; it never falls over to another account.
- At `until` the pin is cleared, and later children are placed as usual. A
  session is never moved by a pin, so the ones already running stay where they
  are.
- The user sets it at a start, or on a live root (its ⋯ menu: "Keep on this
  account", "Unpin"). A pin to a reserve account needs the user's yes, as a
  start there does.

This is placement only. The spare-quota run's `spendOn` becomes a pin on its
spender, so there is one placement rule.

## 2. Deadline: a family is wrapped up and held, once

`deadline` on a root: `{ at, wrappedAt, firedAt }`, and on a sub-agent, which it
holds with what that sub-agent started, apart from its family. Kept by
`DeadlinePolicy` (`src/policies/deadline.ts`), with the pins of §1.

- `WRAP_MS` (15 minutes) before `at`, helm puts one line into the family's
  working turns: commit, push, write where you got to, end your turn. It records
  `wrappedAt`, and skips the line if helm was down until after `at`.
- At `at`, helm stops what still works and holds the family (the bus throttle,
  which the user lifts by typing to it), and records `firedAt`. It fires once: a
  user who resumes a held session is not stopped again.
- A session with no deadline carries on. "Bonus only" is a deadline at the
  reset; "keep going after the reset" is none. The user flips it on the team's
  row.
- Once it fired, writing to the session lifts the hold and clears the deadline.
  A sub-agent held at its deadline is not throttled with its family: its turn
  and those below it are stopped, and the bus refuses to wake it or start work
  under it until the user writes to it.

### Pause at reset

A deadline may be a reset of the account instead of a time:
`reset: { window,
leadMs }` (`five_hour` or `seven_day`). helm keeps `at` on
`leadMs` before that window's next reset on the account the session runs on now,
from the usage figures, once a minute until `at` comes (`trackReset`,
`src/shared/reset-deadline.ts`). So it follows the session to another account
and a reset the provider moves, and once `at` has passed, the next window's
figure is never taken for it. A window whose reset has passed starts afresh at
its next use, so until a figure says, its next reset is a whole window from now.
`wrapMs` replaces `WRAP_MS`; `setBy` says who set it (`user`, `agent`, `helm`).

It spends what is left of a window that would otherwise be lost, and nothing of
the next. It is set:

- by the user: **Pause when quota resets** on a root's menu (one item per window
  the account has reported, with its time), the checkbox on the new-session form
  (the window that resets soonest), and cleared by **Keep going after the
  reset** there or in Details (`set-deadline` with `reset`);
- by an agent, on the user's word only: `pause_at_reset` marks the session
  itself (only ever sooner: a deadline already there that comes first stands),
  and `spawn_session`'s `untilReset` marks the new session. No agent clears one;
- by helm: a spare-quota run's spender is held at the reset and wrapped up at
  the cutoff, and its bonus-only members are held at the cutoff (`leadMs` the
  cutoff's margin), all kept on that account's reset (docs/spare-quota.md).

The row says `until reset · 1 h 12 m`, then `paused at reset`.

Both are state, checked once a minute, so a restart of helm finds them as they
were and applies what is due once.

## 3. Team: sessions listed and acted on as one

`teamId` on a root: a row in `session_teams` (`title`, `concurrent`, `queue`,
`held`, and later `target`).

- **The sidebar** lists a team's roots under one folded row, above the projects,
  like the pinned rows:
  `✦ Spare: claude-third · until 1p · 3
  working · 2 queued`. Unfolding shows
  each root as its usual row (its own children folded under it), with its bonus
  / keep-going chip. A member that needs the user is an item in Needs you as any
  other. The row goes when every member is archived and the queue is empty.
- **Team actions** on the row's ⋯ menu: Stop all (interrupt every working
  member, and hold the queue), Resume queue, Archive finished (members that are
  idle with nothing open), Ungroup.
- **The queue.** A team may hold starts not yet made. helm makes the next while
  fewer than `concurrent` members work, the team is not held, and the start
  still makes sense: its deadline is more than an hour off, the account is
  everyday, signed in, not paused, and quiet does not hold. Only the user's Stop
  all or a layer above (a spare run ending) sets `held`; only the user lifts it.
  So nothing the user did not tick ever starts, and Stop all stays stopped.
- **Batch start** (`start-team`) is the user's command that makes a team and its
  starts, each a full start (directory, prompt, title, worktree, provider,
  account) with its pin and deadline. Up to `concurrent` start at once; the rest
  queue. A plan's proposed sessions (PR #88) are started by the user's Approve
  as children of the agent that proposed them; a batch start is for helm's own
  proposals, where no agent is the parent. Both start exactly what the user saw.

## 4. Quota target: a team paces itself to use an account

`target` on a team: `{ profile, window, goal, by }`, for example "use
claude-third's week to 90% by 12:30". The goal is at most `1 − floor`: the
account's floor (10%, `docs/spare-quota.md` §2) is never spent, so a goal of 95%
could never be met and the team would read "behind" to the end.

Once a minute helm reckons the pace from the window's utilization:

    expected = start + (goal − start) × (now − startedAt) / (by − startedAt)
    ahead    when used > expected + 5 points
    behind   when used < expected − 5 points
    on pace  otherwise

The ±5 point band, and at most one told change every 30 minutes, keep it from
ping-ponging.

- **helm's lever is the queue.** While ahead, the queue starts nothing. While
  behind or on pace, it starts as room allows. This is the cap on downside: the
  most a team can overshoot is what its working members spend before the next
  limit reading.
- **Members are told when it changes**, one line into their working turns:
  ahead, "the team is ahead of its quota target: finish what you have, skip
  optional extras, start nothing new"; behind, "there is room: finish your item
  properly (tests, a review), don't cut corners". Each member's brief says what
  the lines mean. (Not built: the same line in `helm_status`.) A member released
  at the reset (keep going) no longer hears it.
- **Ordinary work comes first.** (Revised 2026-12-25; it was "other work keeps
  off the account".) A team targeting an account does not steer other new
  sessions away from it, and its members are not counted against the room
  ordinary starts see there. The team yields instead: its queue starts members
  only while the account's spare (`spareRoom`) carries more than the ordinary
  sessions working there (`SparePolicy`'s `#roomLeftForSpare`), and a run's
  pinned sessions start no child while it does not. A run the user started
  themselves is exempt; one helm started by itself yields.
- **Not done:** helm does not raise or lower a member's effort or model. The
  drivers cannot all change it mid-session. The pace line asks the agent to do
  it, and the queue does the rest.

## Build order

1. Pins, deadlines and teams: on roots, the start command's options, placement,
   the minute check, the sidebar row and its actions, `start-team` with its
   queue. The spare run's placement moves onto the pin.
2. Quota targets: the pace, the line on change, the queue's lever,
   `#startProfile` keeping off. (`helm_status`'s line: not yet.)
3. The spare-quota offer (`docs/spare-quota.md` §3½).
