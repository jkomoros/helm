# Red CI: notice a red main, claim it once, land a fix fast

Status: design, 2026-12-16. Not built.

The user's words: CI for ACE and Tool is often red. When it is red, agents
that notice should flag it, look whether anyone already called it on Tickets, and
if not, claim it and start a session that lands a principled fix to make it
green, prioritizing landing quickly. And then: "it should actually be more of a
helm feature. Like, in repos you have active agents in that are working towards
landing, it should notice when red, and then claim and fix them if no one else
has".

So this is helm's job, not a rule every agent must remember. helm already knows
which repositories the user's sessions are landing into, already speaks `gh` on
the user's GitHub login, and already starts sessions. It adds a watcher, a lock,
one card, and one kind of session.

## The short version

- **Watch** the default branch of each repository the user has a session landing
  into: one `gh run list` every 5 minutes per repository.
- **Red** means the newest finished run of some workflow on main failed, and no
  newer run of that workflow is still going.
- **One card** in the sidebar: "acme/ace main is red: lint, e2e since
  abc1234 (14:02)". It has three buttons: **Fix it**, **Not now** and **Off for
  this repo**. In v1, Fix it is the user's approval for everything the fixer
  does outward: the Tickets claim, a rerun, the PR and the merge.
- **One fixer per repo.** The lock is the fixer session itself. While a
  non-archived session holds the repo's red-CI tag, helm starts no other.
- **The fixer checks Tickets first.** If an open Topic already claims this
  failure, the fixer stops and reports it. If not, it claims an existing Topic
  or files a new one, then fixes. helm itself never reads or writes Tickets.
- **The brief** asks for the smallest principled fix that turns main green. If
  that is not clear within about 30 minutes, it reverts the breaking commit.
- **It gives up** when main goes green some other way, after two red attempts on
  its own PR, after 2 hours, or when the fix needs a human decision. Then it
  says so on the Topic and releases the claim.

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
2. **The fixer, as its first step.** It searches Tickets from the repo's lib
   checkout:
   `deno task -q tickets search --exclude '^\[RESOLVED' --exclude '^\[OBSOLETE' <repo> red`,
   plus the workflow and test names, and `similar` with the failure text. It
   also runs `gh pr list --search` for open PRs that touch the failing files.
   - If an open Topic or PR has someone fixing this failure, with a claim or PR
     less than 2 hours old, the fixer stops. It writes nothing and reports
     "already claimed: top/N by X". helm shows that on the card, links the
     Topic, and does not offer the failure again. It re-offers only if main is
     still red 2 hours later.
   - Otherwise, it claims.

Why the fixer and not helm checks Tickets: matching a free-text Topic to a CI
failure is a judgement, which a model does well and a regular expression does
badly. It also keeps the Tickets client and the team identity out of helm's
process. That check costs a few tool calls of a session the user already
approved.

## 4. Claiming

**On Tickets** (the fixer, under the user's Fix it):

- If there is an open Topic about this failure that nobody has claimed, the
  fixer comments on it: "Claiming: a helm session is fixing this (main red since
  abc1234: lint, e2e). PR to follow." It signs with the `agentName` from the
  user's instructions (`alice-claude`).
- If there is none, it files one:
  `[RED] owner/name main: lint, e2e failing
  since abc1234`. The body gives the
  run URLs, the first failing commit and its PR, and the failing step's last
  lines. Then it adds the claim comment.
- When the fix lands, it links the PR (`tickets link --kind pr`) and comments
  "Landed in #N, main green at <sha>". If it filed the Topic, it retitles it
  `[RESOLVED] …`. When it gives up, it comments what it found and "Releasing the
  claim."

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
want.

**Between two helms.** Two Macs running helm against the same repo, or two
people, are what the Tickets claim is for. The fixer's Tickets check is the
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
> this: claim it on Tickets, fix it, and land the fix. Landing quickly is the
> priority.
>
> 1. Read the repo's AGENTS.md or CLAUDE.md, and follow its landing rules.
> 2. Check Tickets and open PRs for someone already on this (commands below). If
>    someone is, write nothing, and end with "already claimed: <link>".
> 3. Claim: comment on the Topic, or file one (format below).
> 4. Read the failing logs (`gh run view --log-failed`). If the failure looks
>    flaky (unrelated to the diff, or it passes locally), rerun the failed jobs
>    once with `gh run rerun --failed`. If that passes, note the flake on the
>    Topic and end.
> 5. Fix the cause, not the symptom: no skipped tests, no loosened assertions,
>    no retries added to hide it. The smallest change that is right. If within
>    about 30 minutes the right fix is not clear, or it would be large, revert
>    the breaking commit instead. Say why in the PR and on the Topic, and
>    mention the author.
> 6. Before you open the PR, fetch main. If main is green already, stop.
> 7. Open the PR, and merge it as soon as its checks pass, if the repo's rules
>    let an agent merge. If they require a review, request one and end your turn
>    saying so.
> 8. Comment on the Topic with the PR, and end with a short report.
>
> Give up, say why on the Topic, and release the claim if: the fix needs a human
> decision (which revert, a product call), your PR's CI has been red twice for
> reasons of its own, or 2 hours have passed.

## 6. When it gives up

| What happens                              | Who notices | What helm does                                                                                                |
| ----------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------- |
| Main goes green before the fixer has a PR | helm's poll | Stops the fixer's turn, notes "main went green on its own", and releases the lock. The user archives it.      |
| Already claimed on Tickets                 | fixer       | Card shows the link. The failure is not offered again for 2 hours.                                            |
| Needs a human decision                    | fixer       | Its turn ends on a question, which shows as Needs you. The lock is held, and the user answers or archives it. |
| Its own PR red twice, or 2 hours spent    | fixer       | It comments on the Topic and releases the claim. helm marks the key as given up and does not offer it again.  |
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

Writing to the team's Tickets board, rerunning jobs, opening a PR on a team
repository and merging it are all outward-facing. In v1, **every fixer needs one
click: Fix it.** The brief records that the user approved those acts for this
failure, and nothing wider. The fixer runs in the user's usual permission mode,
so whatever that mode already asks about is still asked.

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

## 10. Decisions for the user

1. **Approval:** one click per break in v1 (Fix it), with auto per repo later.
   Or auto from the start for ACE and Tool?
2. **Revert as the fallback:** may the fixer revert a teammate's commit when the
   fix is not clear within about 30 minutes?
3. **Merge:** may the fixer merge its own PR once green, where the repo's rules
   allow it, or should it always stop at a PR for review?
4. **Who checks Tickets:** the fixer (this design), and not helm itself. That
   keeps the team identity out of helm, but helm can't show "already claimed"
   until a fixer has looked.

## Not done

- Telling the other sessions working in a repo that main is red and being fixed,
  so they don't each chase it. Their PRs' red checks already show on their
  lifecycle lines. A later step: when the fixer lands, helm messages each of
  them once to "rebase onto main, now green".
- Red on branches other than the default, and on release branches.
- CI outside GitHub Actions. Commit statuses from other systems could come from
  `gh api repos/o/r/commits/<sha>/status` later.
