# Red CI: notice a red main, claim it once, land a fix fast

Status: v1 built, 2026-12-16 (`src/host/red-ci.ts`). The user decided the
questions in section 10; "As built" below says where v1 differs from the design.

The user's words: CI for the team's main repositories is often red. When it is
red, agents that notice should flag it, look whether anyone already called it on
the tracker, and if not, claim it and start a session that lands a principled
fix to make it green, prioritizing landing quickly. And then: "it should
actually be more of a helm feature. Like, in repos you have active agents in
that are working towards landing, it should notice when red, and then claim and
fix them if no one else has".

So this is helm's job, not a rule every agent must remember. helm already knows
which repositories the user's sessions are landing into, already speaks `gh` on
the user's GitHub login, and already starts sessions. It adds a watcher, a lock,
one card, and one kind of session.

## The short version

- **Watch** the default branch of each repository the user has a session landing
  into: one `gh run list` every 5 minutes per repository.
- **Red** means the newest finished run of some workflow on main failed, and no
  newer run of that workflow is still going.
- **One card** in the sidebar: "owner/name main is red: lint, e2e since abc1234
  (14:02)". It has three buttons: **Fix it**, **Not now** and **Off for this
  repo**. In v1, Fix it is the user's approval for everything the fixer does
  outward: the tracker claim, a rerun, the PR and the merge.
- **One fixer per repo.** The lock is the fixer session itself. While a
  non-archived session holds the repo's red-CI tag, helm starts no other.
- **The fixer checks the tracker first.** If an open ticket already claims this
  failure, the fixer stops and reports it. If not, it claims an existing ticket
  or files a new one, then fixes. helm itself never writes the tracker; since
  2026-12-19 it may read it through a configured command, before the card asks
  (see "A claim on the tracker" below).
- **The brief** asks for the smallest principled fix that turns main green. If
  that is not clear within about 30 minutes, it reverts the breaking commit.
- **It gives up** when main goes green some other way, after two red attempts on
  its own PR, after 2 hours, or when the fix needs a human decision. Then it
  says so on the ticket and releases the claim.

## 1. Which repositories count

A repository is **active** when a non-archived session that was active in the
last 24 hours is working toward landing in it. That is, its directory is a
linked worktree on a branch ahead of the default branch, or it has an open pull
request. `landingOf` (`src/host/landing.ts`) and the pull request lookup
(`src/host/pulls.ts`) already tell helm both. A repository is named by its
`origin` remote's `owner/name`, as the `lifecycle` config already names it. Its
primary checkout is the first path that `git worktree list` gives.

The set is recomputed when the watcher ticks, from sessions helm already holds.
A repository drops out a day after its last landing session goes quiet, so helm
stops polling it.

helm's own repository counts like any other.

## 2. Noticing red, cheaply

Every 5 minutes, for each active repository not turned off, helm runs one call:

```
gh run list -R owner/name --branch <default> --limit 30 \
  --json databaseId,workflowName,headSha,status,conclusion,createdAt,url
```

Then, for each workflow:

- **Green** if its newest completed run succeeded (or it has none).
- **Red** if its newest completed run ended `failure` or `timed_out`, and no
  newer run of the same workflow is queued or in progress. `cancelled` and
  `skipped` are ignored. If a newer run is going, helm waits for it, because
  someone may just have pushed the fix.

The repository is red while any workflow is red. A failure is keyed by
(repository, the oldest red head SHA among the red workflows). That is the
commit that broke main as far as CI can tell. A new key appears only when main
goes green and then red again.

When the default branch's name is not known yet, helm reads it once with
`gh repo view --json defaultBranchRef`.

**Cost to GitHub.** Three active repositories make 36 calls an hour. GitHub
allows 5,000 an hour per login, and helm's existing pull request lookups are of
the same order. The watcher runs with no page open; this is the first thing in
helm that polls, so it is one timer for all repositories, not one per page. The
5 minute cadence is `redCi.pollMinutes`.

The same `Runner` and error handling as `pulls.ts` apply: if `gh` is missing or
logged out, the watcher stops and says so once.

## 3. Has someone already called it?

Two places are checked, in two steps.

1. **helm, before it shows the card.** It skips the card if a non-archived
   session already holds the repo's red-CI tag (see the lock below). It also
   lists, on the card, any open pull request on the repository whose head branch
   belongs to one of the user's sessions and was pushed after the failure began.
   That is a hint, not a gate: "your session _fix-lint_ has a PR open since the
   break". The user can press Not now.
2. **The fixer, as its first step.** It searches the tracker (`redCi.tracker` in
   the config says, in words for an agent, what it is and how to use it; left
   out, the repository's GitHub issues) for `<repo> red`, the workflow and test
   names, and the failure text. It also runs `gh pr list --search` for open PRs
   that touch the failing files.
   - If an open ticket or PR has someone fixing this failure, with a claim or PR
     less than 2 hours old, the fixer stops. It writes nothing and reports
     "already claimed: <link> by X". helm shows that on the card, links the
     ticket, and does not offer the failure again. It re-offers only if main is
     still red 2 hours later.
   - Otherwise, it claims.

(Reversed in part on 2026-12-19: see "A claim on the tracker" below.) Why the
fixer and not helm checks the tracker: matching a free-text ticket to a CI
failure is a judgement, which a model does well and a regular expression does
badly. It also keeps the tracker's client and the team identity out of helm's
process. That check costs a few tool calls of a session the user already
approved.

## 4. Claiming

**On the tracker** (the fixer, under the user's Fix it):

- If there is an open ticket about this failure that nobody has claimed, the
  fixer comments on it: "Claiming: a helm session is fixing this (main red since
  abc1234: lint, e2e). PR to follow." It signs as the user's instructions say.
- If there is none, it files one:
  `[RED] owner/name main: lint, e2e failing
  since abc1234`. The body gives the
  run URLs, the first failing commit and its PR, and the failing step's last
  lines. Then it adds the claim comment.
- When the fix lands, it links the PR and comments "Landed in #N, main green at
  <sha>". If it filed the ticket, it marks it resolved. When it gives up, it
  comments what it found and "Releasing the claim."

**In helm (the lock).** The lock is the fixer session itself. At start, helm
tags it with `redCi: { repo, key, workflows }`. The tag is a `helm.redCi` event
in its log, plus a column so it can be looked up. While a non-archived session
holds a tag for the repository, helm starts no other fixer there and shows no
card. A newly red workflow in the same repository is added to the running
fixer's failure: helm sends it one line ("lint is red too now"). It does not
start a second fixer, because one break usually reds several workflows.

The lock is released when the session is archived, or when its turn ends with a
final report while main is green. Because the lock is a session, it survives a
restart of helm and needs no lease, heartbeat or cleanup. A fixer the user stops
by hand still holds the lock until they archive it, which is what they would
want. A fixer that is idle or parked holds it too, also after its "already
claimed" lapses after 2 hours: the card links to it instead of offering Fix
again. helm also knows a fixer by its worktree, `red-ci-<sha7>`, in case the
table has forgotten it. Fix with such a fixer still there opens it. With none,
Fix never trips on a `red-ci/<sha7>` branch left behind: it takes the first free
`red-ci/<sha7>-N`.

**A fix that landed.** A pull request merged into main since the break that says
it fixes it (the same matching as an open one: "fixes main", "unbreak", the red
SHA) shows as "X's fix landed (PR #N), CI pending", a quiet line with no Fix. It
stays until main goes green, or a red run started after the merge shows that it
did not fix it; then the break is offered again.

**Between two helms.** Two Macs running helm against the same repo, or two
people, are what the tracker claim is for. The fixer's tracker check is the
cross-machine lock; helm's tag is the local one.

## 5. The fixer session

helm starts it as a root session, not a bus child: it has no parent, and its
report goes to the user. It runs in a new linked worktree of the repo's primary
checkout, on branch `red-ci/<sha7>`, with the user's default provider, model and
permission mode. Its title is "Fix red main: owner/name". It counts toward the
same limits and the burn watch as any session.

The brief:

> main of owner/name is red. Red workflows: lint (run URL), e2e (run URL). The
> first red commit is abc1234 ("title", PR #N by author). The user approved
> this: claim it on the tracker, fix it, and land the fix. Landing quickly is
> the priority.
>
> 1. Read the repo's AGENTS.md or CLAUDE.md, and follow its landing rules.
> 2. Check the tracker and open PRs for someone already on this (commands
>    below). If someone is, write nothing, and end with "already claimed:
>    <link>".
> 3. Claim: comment on the ticket, or file one (format below).
> 4. Read the failing logs (`gh run view --log-failed`). If the failure looks
>    flaky (unrelated to the diff, or it passes locally), rerun the failed jobs
>    once with `gh run rerun --failed`. If that passes, note the flake on the
>    ticket and end.
> 5. Fix the cause, not the symptom: no skipped tests, no loosened assertions,
>    no retries added to hide it. The smallest change that is right. If within
>    about 30 minutes the right fix is not clear, or it would be large, revert
>    the breaking commit instead. Say why in the PR and on the ticket, and
>    mention the author.
> 6. Before you open the PR, fetch main. If main is green already, stop.
> 7. Open the PR, and merge it as soon as its checks pass, if the repo's rules
>    let an agent merge. If they require a review, request one and end your turn
>    saying so.
> 8. Comment on the ticket with the PR, and end with a short report.
>
> Give up, say why on the ticket, and release the claim if: the fix needs a
> human decision (which revert, a product call), your PR's CI has been red twice
> for reasons of its own, or 2 hours have passed.

## 6. When it gives up

| What happens                              | Who notices | What helm does                                                                                                |
| ----------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------- |
| Main goes green before the fixer has a PR | helm's poll | Stops the fixer's turn, notes "main went green on its own", and releases the lock. The user archives it.      |
| Already claimed on the tracker            | fixer       | Card shows the link. The failure is not offered again for 2 hours.                                            |
| Needs a human decision                    | fixer       | Its turn ends on a question, which shows as Needs you. The lock is held, and the user answers or archives it. |
| Its own PR red twice, or 2 hours spent    | fixer       | It comments on the ticket and releases the claim. helm marks the key as given up and does not offer it again. |
| Burn watch or quota stops it              | helm        | As for any session.                                                                                           |

A failure key is offered at most once, whatever happens. Only a new key, after
main has been green, brings the card back. That is the cap on cost: at most one
fixer per break.

## 7. What the user sees

- **The card**, at the top of the sidebar where the overage card goes, and
  counted in Needs you (yellow dot, tab count, sound). It reads "owner/name main
  is red · lint, e2e · since abc1234, 14:02". Below that, any hint from section
  3, and the buttons **Fix it** / **Not now** / **Off for this repo**. Not now
  hides this key. Off writes the opt-out.
- **While fixing**, the card shrinks to one line: "owner/name main red · fixing
  in _Fix red main: owner/name_ ›", which opens that session. The session's
  overview is an ordinary session's: its pitch, its PR and CI on the lifecycle
  line.
- **Already claimed:** "owner/name main red · claimed by X on top/N". This is a
  quiet line, not Needs you.
- **Green again:** the line goes away. A fixer that landed shows its report.

**Turning it off.** "Off for this repo" on the card stores the repo in a small
host table, `red_ci (repo, off, key, state, updated)`. It is per-repository
state, not one session's, like `profile_limits`. The same table holds what the
watcher last saw, so a restart does not re-offer a key. `helm.config.json` takes
`redCi: { enabled, pollMinutes, off: ["owner/name"] }`, so the user can also
turn it off in config: `enabled: false` turns the whole feature off. A repo
turned off from the card is turned back on from a "Red CI watch: off" line in
that repo's sessions' details rail.

## 8. Approval in v1, and after

Writing to the team's tracker, rerunning jobs, opening a PR on a team repository
and merging it are all outward-facing. In v1, **every fixer needs one click: Fix
it.** The brief records that the user approved those acts for this failure, and
nothing wider. The fixer runs in the user's usual permission mode, so whatever
that mode already asks about is still asked.

Later, once the user trusts it, `redCi.auto: ["owner/name"]` skips the click for
named repositories. helm then starts the fixer as soon as the key is red for 10
minutes. Not in v1.

## 9. Cost

- **GitHub:** about 12 `gh` calls an hour per active repository. That is
  negligible.
- **Subscription quota:** one ordinary session per break the user approves,
  usually a short one (read logs, small fix or revert, PR). It is bounded to one
  fixer per break, 2 hours, and the burn watch. Breaks that are already claimed
  cost a few tool calls.
- **Build:** about 400 lines and their tests, against `test/fake-driver.ts` and
  a fake `gh` runner. The pieces are the watcher (`src/host/red-ci.ts`: active
  repos, poll, red rule, keys), the table and its migration, the tag on a
  session, the card and its three commands through `HostApi`, the fixer's start
  (a worktree, a root session, the brief), and the green-stop. Roughly one
  session-day.

## 10. Decisions (the user's, 2026-12-16)

1. **Approval:** every break waits for the user's click on **Fix it**. That
   click approves the fixer's writes to the tracker and GitHub for that break,
   and nothing wider. Nothing is automatic in v1.
2. **Revert:** yes. If the right fix is not clear in about 30 minutes, the fixer
   may revert the teammate's breaking commit on its own, and says so on the
   ticket and mentions the author.
3. **Merge:** yes. The fixer merges its own PR once its checks pass, where the
   repo allows it; the repo's own rules still gate it.
4. **The tracker:** the fixer reads and writes the tracker, not helm. That keeps
   the team identity key out of helm. (2026-12-19: helm may also read it,
   through `redCi.claimCheck`, a command the user configures; see below.)

## As built (v1)

- **Active repositories** are the primary checkouts of non-archived sessions
  changed in the last day that work in a linked worktree of it, plus the
  repository of a running fixer. That stands in for "ahead of main or has an
  open PR": working in a worktree is how work here lands, and it costs no git or
  `gh` call.
- **The lock** is the `fixer` column of the repository's row in `red_ci`, not a
  tag on the session. A row holds one break at a time: `red` (offered),
  `not-now`, `fixing`, `claimed` (until 2 hours on), `spent` (its fixer was
  archived) or `green`. Only `red` waits on the user. A break left any other way
  is not offered again; only green and then red again makes a new card.
- **Already claimed** is read from the fixer's final message: a line "already
  claimed: <link> by <who>". The card then reads "claimed: …" as a quiet line.
- **Green:** when main goes green, the row goes back to `green` and the lock is
  released. A fixer still working with no pull request in its log is stopped,
  with a note "main went green on its own".
- **The card** sits under the sidebar's header, beside the checkout banner, with
  links to each red workflow's run. It counts in the tab's title and chimes when
  it appears. "Fixing in <session> ›" and "claimed: …" are quiet lines that
  count for nothing.
- **Off for this repo** sets `off` on the row; a session there shows "Red CI
  watch: off for owner/name [Turn on]" in its details rail. `redCi.off` in the
  config is the other way, and `redCi.enabled: false` turns the whole watch off.
  A trial start (port 0) never polls.
- **The fixer** is a root session started by `#startSession` with the click's
  `issuedBy`, so only the user's own command can start one, on the automatically
  picked non-reserve account as any start is, in the user's default mode.

Left out of v1: the one line sent to a running fixer when another workflow goes
red. The hint of a session's PR opened since the break (section 3) became "Who's
on it", below. A key is the oldest red SHA among the 30 newest runs; a red
streak longer than that keeps the key it had.

## Who's on it (2026-12-18)

The user clicked Fix it on a red main, and the fixer found that one of their own
sessions had merged the breaking PR and opened the fix seven minutes earlier. A
card asking "fix it?" while one of the user's own sessions is on it costs a
click and a fixer's turn for nothing. So before the card asks, helm looks for
who is on it, with two cheap `gh` calls and what it already knows of sessions:

- `gh api repos/<repo>/commits/<sha>/pulls`, once a break: the pull request that
  merged the first red commit.
- `gh pr list --state open --limit 30`, each tick while the break waits on the
  user: the open PRs, with title, body, branch, head and author.

A session's PRs are the PR links in its log (`pullsOf`, as the lifecycle line
reads them). Then, best first:

1. **One of the user's live sessions**, with an open PR opened since the break
   that says it fixes it, or any PR opened since the break by the session whose
   PR merged it.
2. **That session itself**, with no PR yet: by the user's rules, the session
   that merged a break owns main until it is green.
3. **Someone else**: an open PR opened since the break, not of the user's
   sessions, that says it fixes it.
4. **No one.**

"Says it fixes it" (`fixesBreak`) is narrow on purpose. Anywhere in the PR
(title, body or branch): the first red commit's SHA, or the number of the PR
that merged it. In the title or branch only, as a phrase: main or CI is red or
broken, "unbreak", "fix CI" or "fix main" at its end, or "fix <a red
workflow>". A PR template's body, a revert of something else, or a branch such
as `fix/main-nav` says nothing. A miss shows "no one on it yet", which is what
v1 showed.

The card then reads:

- "acme/app main is red · _Fix lint_ is on it (PR #12)": a quiet line, the
  session's title linking to it, nothing to press. Not Needs you.
- "acme/app main is red · bob is on it (PR #12)": a quiet line linking to the
  PR, with Fix anyway and Off for this repo in its menu only.
- "acme/app main is red · lint · since abc1234, 14:02 · no one on it yet": the
  card of v1, Fix it / Not now / Off for this repo, in Needs you.

**When the owner goes quiet.** An owner's PR that closes drops out of the open
list, so the owner goes. One whose PR has not moved for 30 minutes
(`OWNER_STALE_MS`) while main stays red is dropped too, and the break waits on
the user again (with the chime of a new card). "Moved" is its `updatedAt` when
first found, then each new head helm sees; a session with no PR moves only at
the break. An owner dropped for going quiet is not taken again until its PR has
a new head. When `gh pr list` fails, the owner found last stands until it goes
quiet. A session owner archived is no owner.

**Not owners.** A session parked on the repo's `ci-green` is waiting for someone
else to fix main, not fixing it, so it does not count. A running fixer is the
lock, as before. A fixer started with Fix anyway takes the break as Fix it does.

## A claim on the tracker (2026-12-19)

**Why.** A teammate who claimed a red main on the team's tracker but had not
opened a PR yet showed as "no one on it yet": the user learned of the claim only
by pressing Fix it and letting the fixer find it. The user asked for claims to
show on the card without that click. This reverses, in part, section 3's "helm
never reads the tracker". What made that rule right still holds, so the reading
is kept out of helm: the matching of a ticket to a break, the tracker's client
and the team's identity all stay in a command the user configures. helm only
runs it and reads one line.

**The command.** `redCi.claimCheck` in `helm.config.json`:

```json
"claimCheck": {
  "command": ["/usr/local/bin/red-ci-claim", "{repo}", "{sha}", "{workflows}", "{since}"],
  "cwd": "~/Code/tracker"
}
```

- Its words may name `{repo}` (`owner/name`), `{sha}` (the first red commit),
  `{workflows}` (the red ones, comma-separated) and `{since}` (ISO time). A
  first word `deno` is helm's own Deno, as for `selfPark.refReaders`. `cwd` left
  out is the repository's primary checkout.
- Exit 0 with a line `claimed <who> <url>`: claimed. Exit 1: not claimed.
  Anything else (another code, a timeout of 30 seconds, exit 0 with no such
  line) is a problem: logged once, and the card goes on as if the command had
  not run, keeping what it said last. It fails open.
- It runs while a break waits on the user (`red`): when the break is first seen,
  then at most every 10 minutes (`CLAIM_CHECK_MS`). How old a claim may be is
  the command's call; helm takes a claim while the command reports it.
- Left out, helm asks no tracker, and nothing changes.

**The card.** A claim ranks with someone else's fix PR: below the user's own
sessions, and below a PR that says it fixes the break, which says more. The card
reads "acme/app main is red · alice is on it (claimed)", a quiet line linking to
the claim, with Fix anyway and Off for this repo in its menu. When the command
stops reporting the claim, the card asks the user again.

**The fixer still checks.** Its brief is unchanged: it searches the tracker
itself first, belt and braces, since the command may miss a claim worded
differently.

## Waiting for green (`wait_for_green`)

An agent that cannot land because main is red calls the bus tool
`wait_for_green` (with `repo` as `owner/name`, or left out for its own) and ends
its turn, rather than polling. The bus instructions tell it to.

Since self-park (docs/self-park.md) it is shorthand for
`park_until({conditions: [{kind: "ci-green", repo}]})`:

- Green means CI on the **newest commit** of main has finished green: its check
  runs, read as the archive gate reads a merge commit's (`MergeChecks.head`,
  `commitCi` in `src/host/archive-gate.ts`), so the two cannot disagree. Not the
  verdict of main's last finished runs, which right after a merge is the commit
  before's. While that commit's checks run, or before any started, it is
  pending; if one failed, red; either way the session parks, and the reply says
  how it stands. A commit with no checks at all counts as green once
  `NO_CHECKS_GRACE_MS` (10 minutes) has passed since it landed.
- If main is green already, the tool says so at once, and nothing is parked.
- Otherwise it is a wait like any other, in the session's log, so it survives a
  restart. The red CI watch asks the wait watch which repositories are waited
  on, and reads each on every tick, even when no session lands there and even
  when the card is turned off for it.
- On the first green read, the wait fires and helm wakes the session: "Woken: CI
  on the newest commit of owner/name's main is green". The wait's deadline (7
  days) asks the user, and archiving the session ends it.
- While it waits, the session's row is quiet: "waiting: main green on CI". That
  is not Needs you: helm wakes it.
- Waits kept in the old `red_ci_waits` table are made waits once, at start.

## Not done

- Telling the other sessions working in a repo that main is red and being fixed,
  so they don't each chase it. Their PRs' red checks already show on their
  lifecycle lines. A later step: when the fixer lands, helm messages each of
  them once to "rebase onto main, now green".
- Red on branches other than the default, and on release branches.
- CI outside GitHub Actions. Commit statuses from other systems could come from
  `gh api repos/o/r/commits/<sha>/status` later.
