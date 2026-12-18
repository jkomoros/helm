# Session groups: pins, groups, quota targets, batch starts

Status: design, being built in steps (see Build order).

## Why

The user asked for helm to come to them when an account has quota that would
go unused at its reset ("this account has extra quota, here's some stuff we
could kick off on it"). Then they asked for more. The sessions it starts should
all run on that one account, unlike the usual least-used placement. They should
pace themselves together to use about 95% of it by the reset. Each should be
marked either "keep going after the reset" or "only as a bonus". And: "it's not
a MODE, it's a suite of small things for sessions that allows this whole
behavior in a group."

So this is four small primitives, each useful on its own, with the spare-quota
offer as a thin layer on top (`docs/spare-quota.md` §3½). The existing
spare-quota run (§5, a spender session that picks work) stays for the
automatic switch. The offer does not use it: there the user did the picking,
so an agent that picks again would only spend quota on choosing.

## 1. Pin: a session stays on one account, until a time

`pin` on a session: `{ profile, until, then }`.

- **While pinned**, the session and every session it starts run on `profile`.
  A child is placed there instead of on the least-used everyday account
  (`#startProfile`), and inherits the pin as it stands.
- **`until`** (a time, or none). At it, `then` happens:
  - `release`: the pin is cleared from the session and its family. They carry
    on as ordinary sessions, and later children are placed as usual.
  - `stop`: the family is told to wrap up 15 minutes before (`WRAP_MS`):
    commit, push, write where it got to, end the turn. At `until` helm stops
    what still works and holds the family (the bus throttle, which the user
    lifts by typing to it). The pin stays, so nothing resumes onto another
    account by itself.
- **Who may pin.** The user, at a start or on a live session (its ⋯ menu: "Keep
  on this account until…", "Unpin"). An agent only by spawning a child, which
  inherits its own pin; it cannot pin anything to another account. A pin to a
  reserve account needs the user, as a start there does.
- A pin never moves a session: it says where new turns of new sessions go. A
  session is only ever on one account anyway; the pin keeps its children there
  too, and gives a time at which that ends.

This is what a spare-quota run did with `spendOn` and its cutoff. The run now
uses it.

## 2. Group: sessions listed and acted on as one

`group` on a session: the id of a row in `session_groups` (`id`, `title`,
`created_at`, `target`, `queue`).

- **The sidebar** lists a group's sessions under one folded row, above the
  projects, as the pinned rows are: `✦ Spare: claude-third · until 1p · 3
  working · on pace`. Unfolding shows the member roots, each as its usual row
  (its own children folded under it). A member that needs the user is an item
  in Needs you as any other. The row goes when every member is archived.
- **Group actions**, on the row's ⋯ menu: Stop all (interrupt every working
  member), Archive finished (archive members that are idle and have no open
  request), Ungroup.
- **Membership** is set at start (the start command's `group`). A session's
  children are in its family already, so they take no group of their own.

The row is drawn from the members' records alone: no session stands for the
group, and nothing about a member changes but its `group` field.

## 3. Quota target: a group paces itself to use an account

`target` on a group: `{ profile, window, goal, by }`, for example "use
claude-third's week to 95% by 12:30".

Once a minute helm reckons the pace from the window's utilization:

    expected = start + (goal − start) × (now − startedAt) / (by − startedAt)
    ahead    when used > expected + 5 points
    behind   when used < expected − 5 points
    on pace  otherwise

The ±5 point band is what stops it ping-ponging: a figure has to move well past
the line to flip the state, and a flip is told at most every 30 minutes.

- **Members see it.** On each flip, helm puts one short line into the members'
  working turns (and none into idle ones):
  `helm: the group is behind its quota target (61% of claude-third's week, 70% expected by now, 95% by 12:30). Go deeper on your item: more tests, a review sub-agent, the next piece of it.`
  Ahead says: "wrap up what you have, skip optional extras, start nothing new."
  `helm_status` gives the same line to a member that asks. The brief of each
  member says what the states mean, so the line needs no more words.
- **helm's own lever is the queue.** A group may hold sessions not yet started
  (`queue`: start commands). helm starts the next one when the group is behind
  or on pace and fewer than its `concurrent` members are working. While ahead,
  nothing new starts. This is the simple cap on downside: the most the group
  can overshoot is what its working members spend in the time it takes the
  state to flip, never more sessions.
- **The hard stop is not the pace.** Pins stop bonus members at their `until`;
  a spare-quota group also stops when the account has nothing spendable left
  (`docs/spare-quota.md` §2: a rush of the user's own always wins). So a goal
  of 95% is approached, and the account's floor (10%) can stop it short: near
  a weekly reset the most it can reach is 90% unless the floor is lowered.

Effort and model are not changed by helm: the drivers do not all support it
mid-session, and an agent told "behind" can start a sub-agent or go deeper by
itself. A follow-up could add it where the driver can.

## 4. Batch start: many sessions in one tap

`start-group`: the user's command that creates a group (title, target,
`concurrent`) and starts its sessions, each a full start (`cwd`, prompt,
title, `worktree`, `pin`). Up to `concurrent` start at once; the rest wait in
the queue (§3). Only the user issues it.

A plan's proposed sessions (PR #88) are started by the user's Approve, one by
one, as children of the agent that proposed them. A batch start is for helm's
own proposals, where no agent is the parent. The two share the rule that
matters: what starts is exactly what the user saw and ticked.

## Build order

1. Pins and groups: `pin` and `group` on sessions, the start command's options,
   placement and inheritance, `until` with `release` and `stop`, the sidebar
   row and its actions, `start-group` with its queue.
2. Quota targets: the pace, the line on flip, `helm_status`, the queue's
   lever.
3. The spare-quota offer (`docs/spare-quota.md` §3½).
