# Self-park: a session waits on something, and helm wakes it

Status: designed 2026-12-16, the user's open questions decided; built in four
phases (below). The code is `src/host/waits.ts`.

The user's words: "There should be a general system where a session can park
itself and say what should be true to unpark it, and then there's some like cron
thing that checks every so often, either mechanistically where possible, so it
triggers immediately, or worst case like every 6 hours or whatever have a little
agent look at the wake up criteria and decide whether it triggered."

Today an agent blocked on something that will happen later (a PR to merge, CI to
go green, a teammate's reply on a ticket, a time of day) has three bad choices:
poll in a loop and burn quota, end its turn and hope someone wakes it, or ask
the user to remember. helm already watches GitHub, knows when sessions end
turns, and can start a turn. So the agent says what it waits on, and helm
watches.

## The short version

- **One tool**, `park_until({conditions, summary, deadline?})`. Any one
  condition wakes the session. A second call replaces the first;
  `conditions: []` cancels.
- **The reply is honest** about how each condition will be checked: "by a timer,
  on the minute", "`gh pr view` every 10 minutes", "a judge reads every 6h; it
  can read the PRs you named and commits on main, not Slack".
- **Checked mechanically where possible**: time, another session's turn or
  archive, the user, CI, a PR, a commit landing, a shell command the user
  approved. Only free text goes to a judge model, every 6 hours by default.
- **The wake is a turn**, a system prompt: "Woken: <condition> — <evidence>. You
  parked for: <summary>". It is never lost silently.
- **The user's word ends it**: any message from the user ends the wait. Bus
  messages do not, but each reminds the agent what it still waits on, so it
  drops a step that is done or stale.
- **A deadline** (7 days by default, 14 at most) ends it without waking the
  agent: the user gets a Needs-you card, with **Wake now** and **Stop waiting**.
- **Quiet while it waits**: the row stays in its group, dimmed, with ⏸ and
  "waiting: <summary> · next check 6p". It is not in Needs you, the tab count or
  the chime, unless it waits on the user.

## 1. Names

The user's own "park" (`b`, `helm.parked`, docs/parking.md) and the burn watch's
throttle (`helm.bus.parked`) already use the word, so inside helm this is a
**wait**. The tool keeps the user's word, `park_until`, because that is what an
agent should reach for. A session can be parked by the user and waiting on its
own at once; the two are independent.

## 2. The tool

```
park_until({
  conditions: [1..5 conditions],   // any one wakes the session; [] cancels
  summary: "PR #812 merged",        // ≤ 80 chars, shown on the row
  deadline?: "3d" | ISO time        // default 7d, at most 14d
})
```

The standing instructions, beside `waiting_on_user`, say: "When you end a turn
blocked on something outside you that will happen later, call park_until with
what would let you continue, then end your turn. Do not poll. Do not use it to
avoid finishing."

`waiting_on_user(action)` stays, and becomes shorthand for
`park_until({conditions: [{kind: "user", action}], summary: action})`.
`ask_user_to_send(to, via, message, link?)` is the same wait, its
`helm.waiting-on-user` event carrying the draft (`send`), so the card shows the
message to copy and send, and a box for the reply. The draft is the whole
message, Markdown and all (at most 12,000 characters); as the newest such event
is the one that counts, a corrected draft replaces the one before. While it
waits on the user, `request_archive` is held (docs/agent-bus.md).
`request_approval(act, detail?, link?)` is the same wait again, its event
carrying the act (`approve`): the card says what the agent would do, with
**Approve** (the user's message "Approved: <act>"), **Don't**, and a box to tell
it something else. It is listed under Needs you for the user even when the
session has a parent, as `waiting_on_user` is: the go is the user's to give. The
parent's report of that turn says so, and tells it not to ask again; a parent
that asks anyway is linked to it as a relayed question, so answering either
settles both. Unlike the other cards, a reply does not take it down: it stands
until the user answers from the card (Approve, Don't or its box, whose prompt
carries `answersApproval` and is recorded with `answers`, the card's seq), says
Done, or the agent replaces it with a newer card or takes it back (`park_until`
with `conditions: []`, which writes a `helm.waiting-on-user` with `withdrawn`).
A message about something else leaves it standing, and helm adds a line to that
message telling the agent so; the agent's next message after a Done that took it
down unanswered says that too, and a newer card that replaces it says so in its
tool result (`standingApproval` in `attention.ts`). A turn that ends idle with
words that say it awaits the user's go ("that needs your go", "waiting for your
approval"), having called neither, is listed with the same card, guessed
(`awaitingGo` in `attention.ts`).

A condition whose kind needs a shell command (`command`) is given only through
`park_until_command`, the same tool with permission asked (section 4).

### Condition kinds

| Kind            | Arguments                                                    | Checked by                                                                                                                     | When                      |
| --------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ | ------------------------- |
| `time`          | `at`: ISO time or `30m`, `2h`, `1d`                          | helm's clock                                                                                                                   | within 15 s               |
| `session`       | `sessionId`, `on`: `turn-ends` \| `archived`                 | helm's own status changes and archiving                                                                                        | at once                   |
| `user`          | `action`, `after?: true`                                     | the user: Needs you shows it; a reply wakes                                                                                    | at once                   |
| `ci-green`      | `repo?`, `branch?` (default: the default branch)             | the newest commit's check runs, on the red-CI watch's tick                                                                     | every 5 min               |
| `pr`            | `repo?`, `number`, `state`: merged\|closed\|any\|checks-done | `gh pr view --json state` (with `statusCheckRollup` for checks-done: every check on the head finished, or it merged or closed) | every 10 min              |
| `landed`        | `repo?`, `ref`                                               | `git fetch`, `merge-base --is-ancestor`                                                                                        | every 10 min              |
| `branch-landed` | `repo?`, `branch`                                            | `gh pr list --head --state merged`; the tip vs. main by `gh api compare`                                                       | every 10 min              |
| `command`       | `cmd`                                                        | runs in the session's directory; exit 0 = met                                                                                  | every 10 min              |
| `deployed`      | `target`, `commit` (7–40 hex digits)                         | the target's configured check; exit 0 = met                                                                                    | every 10 min              |
| `release`       | `repo?`, `tag?`, `asset?`, `after?`, or `target`             | `gh release list` (+ `view` for assets)                                                                                        | every 10 min              |
| `ref-changed`   | `ref` (one a configured reader reads)                        | its `follow`, pushed; else its output vs. a park-time digest                                                                   | at once; else every 5 min |
| `text`          | `criteria`, `refs?`, `every?` (1–24 h, default 6)            | a judge model reads the evidence                                                                                               | every `every` hours       |
| `helm`          | `action`, and its target (below)                             | the state the user's commands change                                                                                           | at once                   |
| `browser`       | `selector`, `present?` (default true), `url?`                | the tab of helm's browser the session holds (docs/browser.md)                                                                  | on each load; every 5 s   |

A `user` condition is the user's to do now: Needs you lists the session at once.
For a step they cannot do until something else happens ("once the app's release
ships, install it and try the pairing"), the agent either parks on that other
thing alone, and asks the user when it wakes, or adds the step with
`after: true`. A gated step needs another condition beside it (helm refuses one
alone); while the wait is open it is not the user's, so the session stays out of
Needs you and its Overview lists the step quietly, as "then you: …", among what
it waits for. When another condition is met, helm wakes the agent as for any
other, and the agent asks the user then. The user's reply still ends the wait,
as any message from them does. If a plain `user` step's action begins "Once",
"When" or "After" beside other conditions, the reply to `park_until` suggests
the gated form.

`helm` waits on the user doing something in helm itself, so the agent need not
ask them to come back and say "done":

| `action`           | Target               | Met when                                                              |
| ------------------ | -------------------- | --------------------------------------------------------------------- |
| `machine-granted`  | `machine?`           | the session may use it (left out: any machine it was not given)       |
| `session-started`  | `sessionId`          | that session, held for the user's yes, is started or declined         |
| `mode-changed`     | `mode?`              | its permission mode is `mode` (left out: differs from parking)        |
| `model-changed`    | `model?`             | its model is `model` (left out: differs from parking)                 |
| `dream-accepted`   | `id`                 | the dream is accepted, or dropped                                     |
| `update-accepted`  | `commit?` (7–40 hex) | helm runs a version with `commit` (left out: a new version)           |
| `update-applied`   | `commit?` (7–40 hex) | as `update-accepted`, once the user has accepted: not on the user     |
| `quiet-ended`      |                      | quiet mode's demo is over (docs/quiet.md); not a wait on the user     |
| `panel-sent`       | `panel`              | the user answers the open panel (docs/agent-panels.md, step 5)        |
| `browser-returned` |                      | a take-over of helm's browser ends, or the session no longer holds it |

Each is read from state only the user's own commands change
(`src/host/helm-actions.ts`), so no agent can meet one. It is looked at after
every command and on every tick, so it wakes at once, and survives a restart (an
accepted Update is one). A wait with one is a wait on the user: Needs you shows
the action ("Allow it studio (its ⋯ menu, Machines it may use)"), and Done still
ends it. `waiting_on_user` is unchanged; `park_until` with a `helm` condition is
the one call that does both. A wait on `dream-accepted` carries the dream's id
to the card, which shows the item with Accept and Drop in place. A wait on
`panel-sent` is a question whose body is a page: the user's send from the panel
is their message, which ends the wait as any message of theirs does, and the one
thing read from state is a panel the agent closed itself, which fires the wait
saying so. A wait on `browser-returned` follows `browser_hand_over`
(docs/browser.md): the hand-over's own card, with Take over, is the Needs you,
and the wake says why the take-over ended and the site (scheme and host) the tab
was left on. Parked with no hand-over open (the user took the browser over on
their own), it is not a wait on the user. It is read from the session's log (the
take-over's end) and the browser's lease. It counts a take-over that ended after
the hand-over, or after the start of the take-over under way, so one that ended
before the park is met at once; it is met at once too when nothing is handed
over and the user does not have the browser, and fires when the session no
longer holds the browser, as after a restart. Beside it, while a hand-over is
open, a condition with a card of its own (`user`, another helm action) is
refused, since that card would replace the hand-over's Take over.

`browser` waits on the page in helm's browser that the session holds: met when
it has an element matching `selector` (or, with `present: false`, has none), on
an address matching `url` if one is given (a part of the address, or a glob in
which only `*` is wild). Its use is "wake me once the user has signed in",
beside `browser-returned` after a hand-over, so it is looked at while the user
holds the browser too. See docs/browser.md, "A wait on the page".

`repo` is `owner/name`; left out, it is the session's own repository's origin.
`deployed` waits for a deployment to run a version that includes a commit (see
4½). A `session` condition remembers the target's newest event at park time, so
a turn that ended before the park does not count.

## 3. The log

Everything is in the append-only event log of the waiting session:

- `helm.wait` {id, conditions, summary, deadline, parkedAt}: a wait begins.
- `helm.wait-check` {id, condition, verdict, quote?, reason, at}: one look that
  said something worth keeping (a judge's verdict, a failed check). A mechanical
  check that found "not yet" writes nothing, so a wait does not fill the log.
- `helm.wait-end` {id, why, condition?, evidence?, issuedBy?}: it ends. `why` is
  `fired`, `user` (the user spoke, or pressed Wake now), `deadline`, `replaced`
  (a second `park_until`), `cleared` (`conditions: []`, or Stop waiting), or
  `archived`.

A wait is open when its session's newest `helm.wait` is newer than its newest
`helm.wait-end`. At start helm reads that for each session, re-arms what is
open, and on its first tick fires whatever fell due while it was down.

A wake that has fired is owed until a wake prompt (a `helm.prompt` whose origin
reason is `wake`) follows the `fired` end in the log. So an owed wake survives a
restart too.

## 4. A shell command, with permission

The user chose to include `command` in v1. Running a command on a timer is
something the session's permissions must allow, so a `command` condition is
accepted only by `park_until_command`, which is `park_until` with
`asksPermission`: the provider asks as it does for the agent's own commands, the
way `run_on_machine` does. The card shows the exact command. helm runs it only
as approved: the approved condition is stored in the `helm.wait`, and a new
command needs a new call, and a new approval. It runs with a 60 s timeout, no
input, and the session's stripped environment.

## 4½. A deployment, by the user's check

"Wake me once the cloud deployment runs a version with my fix" cannot be read
from GitHub, and every deployment says what it runs differently. So the user
says how, once, in `helm.config.json`, and an agent only names a target and a
commit:

```json
"selfPark": { "deployTargets": {
  "acme-cloud": {
    "check": ["acme", "ssh", "web-1", "--command",
      "git -C /srv/app merge-base --is-ancestor {commit} HEAD"],
    "timeoutSeconds": 60,
    "notYetExitCodes": [1, 128]
  }
} }
```

helm runs `check`, no shell, no input, with `{commit}` replaced by the commit,
in `cwd` (home if left out), within `timeoutSeconds` (60 by default). Exit 0:
the deployment has it, and the wait fires. An exit code in `notYetExitCodes`
(`[1]` by default; `git merge-base` says 128 for a commit the host has not
fetched): not yet. Anything else, or a timeout, is a failing check: the row and
the card say "check failing: <its last line of stderr>" (an expired login, say),
and helm keeps looking every 10 minutes. The user wrote the command, so it runs
without a permission prompt; the agent's commit is checked to be 7 to 40 hex
digits before it is put in. With no targets configured, `deployed` is refused
with a line saying where to add one, and `park_until`'s description lists the
names configured.

## 4¾. A release, shipped

"Wake me when the next build of the app is out" is a GitHub release: helm
watches it, so no session runs its own `gh release list` on a timer.

```json
{
  "kind": "release",
  "repo": "acme/app",
  "tag": "app-*",
  "asset": "*.dmg",
  "after": "app-1.2"
}
```

It is met by a published release (never a draft; a prerelease only with
`"prerelease": true`) of `repo` (left out, the session's own) whose tag matches
the glob `tag` (left out, any), newer than `after`: published after the `after`
release was, read once at park time; if `after` is no release helm can read, a
tag with higher version numbers (`app-1.10` > `app-1.9`); left out, published
after the park. A tag can exist before its build is uploaded, so with `asset`, a
glob, it is met only once an asset of that release matching it has the state
`uploaded`: the build is shipped. Globs take `*` and `?`.

Every 10 minutes, one `gh release list` per repository serves every session
waiting on it, and one `gh release view` per new release when an asset is named
(the five newest at most). The wake names the release, its tag and its page:
"acme/app published app-1.3, with App.dmg uploaded:
https://github.com/acme/app/releases/tag/app-1.3".

So an agent need not know where a build ships, the user can name it once in
`helm.config.json`:

```json
"selfPark": { "releaseTargets": {
  "app-build": { "repo": "acme/app", "tag": "app-*", "asset": "*.dmg" }
} }
```

and the agent writes
`{"kind": "release", "target": "app-build", "after":
"app-1.2"}`. `park_until`'s
description lists the names configured; a target is read at park time, and
`repo`, `tag` and `asset` beside it are refused.

## 4⅞. A ref that changes, by the user's reader

"Wake me when alice replies on the ticket" needs no judge: the reply changes
what the ticket's reader prints. An agent that had only `text` (a judge every 6
hours) or a background watch of its own kept one running for hours, restarting
it after limits and restarts, and spent millions of tokens re-checking. So:

```json
{ "kind": "ref-changed", "ref": "tk-42" }
```

`ref` must be matched, whole, by a configured reader's pattern
(`selfPark.refReaders`, section 5); otherwise it is refused with a line naming
the readers and their patterns. At park time helm runs the reader and keeps a
SHA-384 digest of what it prints (trailing whitespace aside) in the condition,
so the baseline is in the `helm.wait` and survives a restart. A ref helm cannot
read at park time is refused, so a wrong ref is said at once. Every 5 minutes
(`REF_WATCH_MS`, on the self-park tick, with the 10-minute watch when they
coincide) helm runs it again; a different digest wakes the session, the wake
carrying the last 1500 characters of the new output. A failing read says "check
failing: <reader>: reading <ref> failed: <last line of stderr>" on the row and
the card, and helm keeps looking. The reader is the user's own config, so it
runs without a permission prompt, as `deployTargets` do. `park_until`'s
description lists the configured readers by name and pattern.

Where the tracker can push changes, a reader gives a `follow` command as well,
and helm does not poll at all:

```json
"selfPark": { "refReaders": [{
  "name": "tickets", "pattern": "\\btk-\\d+\\b",
  "command": ["tickets", "show", "{ref}", "--last", "3"],
  "follow": ["tickets", "follow", "--seen", "{state}", "{ref}"],
  "cwd": "~/Code/tracker-cli"
}] }
```

`follow` blocks until its server tells it the ref changed, prints what changed
and exits. helm starts one for each open wait inside the `park_until` call, so
its first read of an empty `{state}` is the park's baseline, and keeps it
running: an exit 0 with output wakes the session with it; a run past 6 hours
(`FOLLOW_RUN_MS`) is run again; an exit 0 with nothing is run again after a
minute; any other exit says "check failing: <reader>: following <ref> failed:
<last line of stderr>" on the card and is run again after 5 minutes. `{state}`
is a file of helm's, one per wait (`<dataDir>/follow/<wait>-<n>.seen`), where
the command keeps what it has seen, so a change made between runs, or while helm
was down, is told at the next run; helm deletes it when the wait ends.

A follow command must:

- treat a ref its state file does not hold as seen as it stands now;
- print a change before it records it as seen, so a run killed in between tells
  it again next time.

When the wait ends (the user speaks, it is replaced or fires, helm stops), helm
stops its follow, and any process whose arguments name its state file (a
`deno task`'s worker, say), with `pkill -f`. Before a helm's first run of each
follow it does the same, so a follow left running by a helm that crashed cannot
take a change as seen that the new one is then not told. `command` is still run
once at park time, to check the ref can be read.

Any change wakes it, so a reader should print only what matters: the newest few
comments (`--last 3`), not a "last seen" time or a view count that changes on
every read. There is no author filter in helm: a `follow` can leave out the
user's own posts itself (an `--agent-name` flag, say), and an agent woken by its
own post parks again.

## 5. The judge, for `text`

A tool-less call through `#callAgent`, the seam claims and the resource
coordinator use: on `#defaultProfile` (never a reserve profile, never usage
credits), Sonnet by default (`selfPark.judgeModel`), at most
`selfPark.judgeCallsPerDay` (50) a day across helm.

helm gathers the evidence, about 8 KB at most:

- the criteria, the session's parking message, and when it parked;
- `gh pr view` / `gh issue view` of each ref and GitHub URL;
- `git log origin/<default> --since=<parkedAt>` in its repository;
- bus messages it has received since it parked;
- its previous verdict;
- for a ref a configured reader knows (`selfPark.refReaders`), what its command
  prints: each reader maps a regular expression to a read-only command, run with
  `{ref}` replaced by the matched ref, in its `cwd` (else the session's
  directory). A first word `deno` is helm's own Deno. A failed read is said on
  the card. For example, a team tracker's tickets:

  ```json
  "selfPark": { "refReaders": [{
    "name": "tickets", "pattern": "\\btk-\\d+\\b",
    "command": ["tickets", "show", "{ref}"], "cwd": "~/Code/tracker-cli"
  }] }
  ```

It answers JSON
`{verdict: met | not-yet | cant-tell | needs-user, condition,
quote, reason}`.
helm acts on `met` only when `quote` appears word for word in the evidence;
otherwise it is not-yet. Three `cant-tell`s in a row put a line on the card:
"helm can't see enough: Wake now or add a link". `needs-user` puts the session
in Needs you with its reason.

No judge call is made while the session's family is throttled, or while every
non-reserve Claude account is above 90% of its 5-hour window; the check waits
for the next tick. A judge's answer that comes back after the wait ended is
dropped. **Check now** on the card asks the judge at once (within the day's
budget).

Config, under `selfPark` in `helm.config.json`: `judgeModel` ("sonnet"),
`judgeCallsPerDay` (50; 0 refuses `text` conditions), `refReaders` (none; also
what `ref-changed` reads), `deployTargets` (none; section 4½), `releaseTargets`
(none; section 4¾).

## 5½. Trial starts

An update's trial start (port 0, a copy of the database) never watches or wakes:
`main.ts` turns `selfPark.enabled` off there, so a copy cannot wake agents nor
spend judge calls. Waits are re-armed only by the helm that serves.

## 6. Waking

The wake goes the way the coordinator's "carry on" does: the session's command
queue, a recorded system prompt (reason `wake`), then the driver. It says:

> Woken: PR #812 is merged — "state": "MERGED". You parked for: PR #812 merged

- **Held while throttled**: if the family is throttled, or parked for spending
  its unattended turns, the wake is owed, and given on the first tick after that
  is lifted. The row says "woke, held".
- **Held while working**: a session in a turn (a bus message woke it) gets its
  wake when that turn ends.
- **Never lost silently**: a directory that is gone is made again by the heal
  (`heal.ts`). If the agent still cannot be started, the session shows its
  error, and Needs you says "helm could not wake it: <why>".
- A wake is a turn like any other for the burn watch and the coordinator, which
  meter what it spends. It does not count against the unattended-turn allowance,
  which counts bus messages; a wait wakes at most once.

## 7. The user

- **Any message from the user ends the wait** (`why: user`), and the agent is
  told so in the same prompt: "(This ends your wait for: <summary>. Call
  park_until again if still blocked.)". Mark as done ends a wait that waits on
  the user, as it ends `waiting_on_user`.
- **Bus messages do not.** A report from a child, say, starts a turn; the wait
  stays open, and the agent may park again or carry on. So that a wait the
  agent's own words have moved past does not stand for hours (a `user` step
  outside helm the user did but never said so in that session, still listed
  under Needs you), every bus message to a parked session ends with lines of
  helm's, under the delivery's mark: "You are still parked (park_until, since
  <time>) for: <summary>", its conditions, and "If any of these is done or no
  longer needed, call park_until again without it, or with conditions [] to stop
  waiting" (`standingNote` in `waits.ts`). A restart's resume prompt carries the
  same lines. A wake, the user's message and a usage-limit pause do not: the
  first two end the wait, and the last is helm's.
- **Needs you only when it waits on the user**: a `user` condition (not one
  gated `after` another), a judge's `needs-user`, a wake that failed, or a
  deadline. A turn that ended in `park_until` does not count as a question,
  whatever its last words.
- **The deadline**: helm does not wake the agent. Needs you says "Nothing it
  waited on happened in 7d: <summary>", with **Wake now** (a wake prompt saying
  the deadline passed) and **Stop waiting** (done).

## 8. What the user sees

- **The row**, in its group, dimmed, with ⏸ before the title and "waiting:
  <summary> · next check 6p" (or "· watching" for what is checked at once). It
  is not counted in the tab title, does not chime, and is not in Needs you.
  While a session or sub-agent under it is working, it is not paused, and the
  row says so: not dimmed, a green ↳ for the ⏸, the working dot, and
  "waiting: <summary> · 2 working below". It dims once nothing under it works.
  The "Waiting for" card says the same ("2 working below, under Work").
  Folded under its parent, its dot is the working one. Agents are told not
  to park only to wait on a child: the child's report wakes them anyway.
- **The overview**, a card "Waiting for": one row per condition, its icon, its
  words, how it is checked and the last result; **Check now**, **Wake now** and
  **Stop waiting**.
- **The transcript**, quiet lines: "Parked until: …", "Checked: …", "Woke: …".

## 9. Phases

1. **Core**: the tool, the events, re-arm, the honest reply; `time`, `session`,
   `user`; the deadline card; the row line and the Needs-you rules; no question
   for a turn that ended in `park_until`; the user's message ends it; waking,
   held while throttled or working, and failure made visible.
2. **Watched**: `ci-green`, `pr`, `landed`, `command` (with permission) and,
   later, `deployed`, on one shared wait-watch tick every 10 minutes (CI every
   5), deduplicated by kind, repository and target. gh missing is said once, on
   the card.
3. **The judge**: `text`, Sonnet, configured ref readers, and the overview
   card's buttons.
4. **Worktrees on archive**: when the user archives a session, helm removes its
   linked worktree if it is clean, nothing is uncommitted, and its branch is
   merged or pushed. This replaces agents removing their own worktree as the
   last landing step. Built in `src/host/reap.ts`: "pushed" means a remote
   branch contains its HEAD; "merged" means a merged pull request from its
   branch has that HEAD (a squash merge whose branch was deleted).
   `git worktree
   remove` runs without `--force`. A worktree another
   unarchived session works in is kept.

## 10. Decided

- `command` is in v1, behind a permission prompt.
- The judge is Sonnet, not Haiku, every 6 hours.
- The judge may read configured refs, read-only.
- At the deadline the user is asked; the agent is not woken.
- `wait_for_green` (#43, built alongside) is now shorthand for one `ci-green`
  condition, read on the red CI watch's tick; its old table's waits are made
  waits at start.
- `ci-green` watches the default branch only; a pull request's checks are what
  `pr` is for. `pr`'s `closed` means closed without merging; `any` is either.
- `landed` is read in the session's own repository (its primary checkout).
- `branch-landed` is for a long-lived branch with no pull request yet, which may
  still move: it is met when a pull request from the branch is merged (squash
  included; one merged before the wait began counts only if the branch has not
  moved since), or when the branch's tip, read anew at each look, is an ancestor
  of the default branch (a merge commit or fast-forward). A branch deleted after
  its last-seen tip landed still counts; one deleted without landing shows as a
  problem on the card. It reads any repository through gh, at most three calls a
  look: the merged pull requests, the tip, a compare.
- Tools' list parameters are served to ACP and Codex agents as JSON arrays of
  objects; `park_until` also reads `conditions` given as a JSON string.
- A condition read mechanically that is true already is not parked on: the reply
  says "Not parked: … already" and the agent goes on.

## 11. Not built

- Waking on a webhook. Everything GitHub is polled.
- A judge that reads the web, Slack or email.
