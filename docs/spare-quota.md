# Spare quota

Status: approved and built: spare detection and the usage line; the Dreams
backlog (`src/host/dreams.ts`, the `#/dreams` page, `propose_dream`, the seed
list); the run (`src/host/spare-run.ts`: **Spend it**, the pinned family,
`update_dream`, the merge refusal, the wrap-up and the stop); and the switch
"Spend spare quota by itself" on the Dreams page (off until the user turns it
on; a `spare_auto` row, not the config). The offer (§3½,
`src/host/spare-offer.ts`), started as a team (`docs/session-groups.md`). Not
yet: a live pace update for the spender, telling the coordinator the run's
budget, **To dreams** on set-aside claims. Sizing from history is the simple
kind: each run records what it did with each item (`items`, from
`update_dream`), and the next run's brief lists the last five runs on that
provider (what they finished, of what size, for how much of the window).

## The problem

A subscription's quota is use-it-or-lose-it. On 2026-12-16 Gemini's 5-hour
window was at 0.4% with its reset at 6:42pm, and its week was at 0.1%. A Claude
account was at 14% of its week, two days before the reset. Whatever is unused at
a reset is gone. Meanwhile there is a standing list of things worth doing: perf
work, refactors, the permissions debt, features the user asked for once and
never got. Nobody starts them, because each one costs quota the user would
rather keep for the day's work.

So when an account is about to reset with a lot left, helm should spend that
quota on the most valuable items from a standing backlog. It does this by
starting an agent that picks the work. The agent stops before the reset, so
nothing spills into the next window. It only ever uses everyday accounts: never
a reserve account, never usage credits.

## Layers

1. **The backlog** ("dreams"). A ranked list of work items, kept in helm and
   shown in a tab. It is useful on its own, with or without spare quota.
2. **Spare detection.** A pure function over what the forecast already knows. It
   says, per account, "about B% will go unused by T".
3. **The nudge.** A line in the usage panel with a **Spend it** button. The user
   presses it.
4. **The automatic trigger.** Behind a toggle, off by default. It presses
   **Spend it** for the user when the conditions hold.
5. **The run.** One spender session, pinned to the spare account, briefed with
   the budget, the deadline and the ranked backlog. It starts children and
   reports what it got done.

Layers 1–3 can ship first and carry no autonomy risk. Layer 4 is one predicate
on top of them.

## 1. The backlog

There is one table, `dreams`, in `helm.db`. That way it goes with the backup,
and it covers every repo, not just helm. Each row has:

| field     | meaning                                                                             |
| --------- | ----------------------------------------------------------------------------------- |
| `title`   | one line                                                                            |
| `body`    | what and why, with links to docs or PRs                                             |
| `repo`    | the directory it is done in (a trusted repository)                                  |
| `kind`    | `build` (ends in a PR), `think` (ends in a doc or a pitch), `review`                |
| `size`    | `S` / `M` / `L`: a guess, corrected from history (see Sizing)                       |
| `risk`    | `safe`: a run may build it to a ready PR. `ask`: a run may only design it and pitch |
| `rank`    | the user's order; top is most valuable                                              |
| `status`  | `proposed`, `open`, `running`, `ready`, `done`, `dropped`                           |
| `source`  | `user`, `agent:<session>`, `claim:<id>`, `doc:<path>`                               |
| `history` | runs that touched it: session, branch, PR, spend                                    |

Ways in:

- **The user** types one in the Dreams tab, or drags to rank (`<helm-rank>`).
- **Claims.** An item the claims engine classes as `feature` (already set aside,
  with the user's own quote) gets **To dreams**. That is the richest source of
  "things the user asked for once".
- **Agents** call a new bus tool, `propose_dream`, typically at the end of their
  work ("what I'd do next"): helm's guidance asks for 0 to 3 real follow-ups as
  each piece of work wraps up, `request_archive` reminds a session that proposed
  none (once), and one titled like an item already in that repo is refused. The
  backlog has no cap, so no follow-up is lost; where it must fit a bounded space
  (the spender's brief lists at most `BRIEF_MAX_DREAMS`), it takes the newest
  and says how many it left out (`newestOf` in `src/host/dreams.ts`). Their
  items land as `proposed`, and the user accepts one with a single tap. A run
  may work on a `proposed` item but not land it; see decision 3. While an item
  still waits, the agent that proposed it may correct it or take it back with
  `revise_dream` (a fact it got wrong, a narrower scope); once the user has
  accepted or dropped it, it is theirs.
- **The spender itself** proposes what it found but did not have time for.

The page is **Dreams** (`#/dreams`, in the header's ⋯ menu beside Claims). It
has the ranked list (↑ and ↓; drag later if wanted), agents' proposals with
**Accept** and **Drop**, an add box, and what is done or dropped, folded. "Last
runs" comes with the run. **To dreams** on set-aside claims is not built yet.

## 2. Spare detection

This lives in `src/host/spare.ts`. It is pure, beside `forecast.ts`, and uses
the same inputs: `profile_limits`, each window's `rate`, and the reserve and
paused sets.

An account qualifies only if it is everyday (not in `reserveProfiles`, not given
priority by Handoff), not paused for its provider, and signed in.

### Keep what a rush could need, spend the rest

There are two goals: never be caught with no quota when something important
comes up at the last minute, and leave as little as possible unused at the
reset. These meet in one rule. **Hold back the most you have ever used in a
stretch as long as the time left; everything above that is spare.**

    hoursLeft  = resetsAt - now
    unused     = 1 - utilization
    keep(h)    = max(floor, headroom * busiest(h))
    spendable  = unused - keep(hoursLeft)        // > 0 means spare

`busiest(h)` is the provider's largest climb over any `h`-hour stretch in
`limit_samples` (8 days of history; resets count as in `usageRate`), with all
its everyday accounts' climbs added together. helm puts new work on the least
used account, so a rush could land entirely on this one. It is your own worst
rush, measured: what you could spend if you came in with a pile of work right
now. A climb between two readings far apart is spread evenly between them.
`headroom` (1.25) covers a rush bigger than any seen, and `floor` (10% of the
window) is always kept back.

**The rush is met by the whole pool** (revised 2026-12-18). The rush can land on
any of the provider's everyday accounts, and helm sends new work to the
least-used one, so it is held back once, across the pool, not again in each
account. An account's spendable is
`min(unused - floor, unused + others - headroom * rush)`. Here `others` is what
the provider's other everyday accounts have unused in that window, less what was
already offered from them. In each window, offers go first to the account that
resets soonest, since its quota is the first to go. With one account this is the
rule above. On 2026-12-18 at 9:30am, claude-third had 48% unused and reset at
1pm. The busiest 3.5 hours summed across four Claude accounts was 43%. Held back
on that one account alone, the rule kept 54%, so nothing was spare. The other
accounts had 150% unused between them, so the rush fits there with room to
spare. Pooled, 38% is spendable.

This rule accelerates by itself. A week with 60% unused and three days left
keeps back your busiest three days, which may be all of it, so nothing is spare.
With 6 hours left it keeps back only your busiest 6 hours, perhaps 15%, so most
of the 60% becomes spendable. In the last hour only the floor is kept. The
closer the reset, the more is spent and the faster, because even a huge rush
could not use it all.

The same rule sets the **pace**, not only the start. A run's allowed spend rate
is `spendable / hoursToCutoff`, and it is recomputed at every limit refresh. The
spender is told how many children that pace allows (from the run's measured
spend per child-hour; 1 to start, up to `spareQuota.maxChildren`, 6). When
`spendable` reaches 0, because you came back and used the account or the run
used its share, helm throttles the run (§5). So a rush of your own always wins.

A 5-hour window draws on its week too, so its `spendable` is also capped by the
week's own `spendable`. When there is less history than the time left (as for
any week while `limit_samples` is young), the rush is the larger of the worst
stretch seen and three times the provider's weekly pace (the forecast's demand)
over the time left. A provider that runs dry keeps everything back this way
without a rule of its own.

As built (phase 2a, `src/host/spare.ts`): `Host.limits()` adds `spendable` to
each 5-hour and weekly window of an everyday account. The usage head shows
`✦ Gemini ~90% spare until 6:42p` in place of "On track" (a provider running dry
still wins), with every spare account in its hover. On 2026-12-16 this came out
at 90% for Gemini and 0 for every Claude and Codex account.

### Defaults

| setting                     | default        |
| --------------------------- | -------------- |
| `headroom`                  | 1.25           |
| `floor`                     | 10% of window  |
| smallest run worth starting | 5% spendable   |
| cutoff, 5-hour window       | reset − 15 min |
| cutoff, weekly window       | reset − 30 min |
| `maxChildren`               | 6              |
| `maxRunsPerDay`             | 4              |

In the Gemini example (0.4% of the 5-hour window used, reset at 6:42pm, the week
nearly untouched), your busiest Gemini stretches are small. So most of the
window is spendable hours before the reset, and helm offers it from the next
limit refresh. Model-specific pools (Gemini's `3p_*`, Claude's Opus and Sonnet
weeks) are ignored, as in the forecast.

## 3. The nudge

An account whose window resets within 6 hours shows its reset as `today 1p` in
the accent colour. If it has a run's worth spare, a line under its usage row
reads `✦ ~38% would go unused at 1p` and has **Spend it**. The head's line can
be taken by a provider that is running dry, so the row line is what still shows
the nudge then.

The usage panel already shows one forecast line. When something is spare, the
line gains `✦ Gemini: ~90% spare until 6:42p · Spend it`. It is muted, never a
chime, and never in Needs you. **Spend it** starts a run (§5) on that account
with that budget. While a run is going, the line reads
`✦ Spending Gemini · 3
working · stops 6:27p` with **Stop**.

## 3½. The offer

### Why

The nudge (§3) is a muted line in the usage panel. On 2026-12-18 an account sat
at 52% of its week with its reset at 1pm, 55 dreams were open, and nothing was
spent: nobody looked at the panel, and the switch (§4) was off. The user asked
for helm to come to them: "this account has extra quota, here's some stuff we
could kick off on it". It is a proactive call to start several sessions, all on
that one account, pacing themselves together to use it.

It is a thin layer over the general primitives in `docs/session-groups.md`:
detection (§2), plus a proposal the user ticks, started as a team with pins,
deadlines and a quota target.

### What the user sees

When an everyday account has spare quota early enough to use it, and at least
one dream fits, Needs you gets one quiet line (drawn like "answer ready", never
a chime):

    ✦ Spare quota: claude-third · ~38% until 1p · 4 suggestions

It opens the offer at the top of the Dreams page:

- the account, the budget (percent of the window) and the deadline;
- the suggestions, pre-ticked: dreams that fit the budget and the time, in the
  backlog's order. Each shows its title, repo, size, what it gets (built to a
  PR, or design only), its estimated share of the budget, and **bonus only** /
  **keep going after the reset** (bonus only by default);
- "More", unticked: the other dreams the account could take, to swap in;
- a running total of the ticked items against the budget (over budget is
  allowed, and shown in the warning colour);
- **Start these**, **Not now**, and **Don't offer for this account**.

When nothing fits (no dream the account could take, none in a repo that provider
has worked in, none that fits the time), there is no Needs you line: the Dreams
page says so beside the account's spare, and why. The reviewer of this design
pointed out that on Gemini, where only accepted, safe dreams qualify, "nothing
fits" would otherwise be the most common line in Needs you.

### Start these

**Start these** is a batch start (`docs/session-groups.md` §3):

- a team titled `Spare: claude-third until 1p`, with the target "use this window
  to its goal (95%, at most `1 − floor`) by the cutoff" and `concurrent` =
  `childrenFor(budget)` (1 to 6). The rest of the ticked items wait in the
  team's queue and start as the pace allows: six sessions at once on one account
  would overshoot between limit readings;
- one session per ticked item, in a new worktree of the item's repository,
  pinned to the account until the cutoff. A **bonus only** item has a deadline
  at the cutoff: it is wrapped up and held, and its dream goes back to `open`
  with a note of where it got to. A **keep going** item has none: at the cutoff
  its pin is cleared and it carries on as an ordinary session. The user can flip
  either on the team's row while it runs;
- each briefed with its dream (body, where an earlier run got to, its PR), the
  deadline, the risk rule (a `safe` build goes to a ready PR; an `ask` item gets
  only a design), and what the pace lines mean.

There is no spender session. The team is also a `spare_runs` row that names it
(`teamId`), with its members read from the team, so what a run has applies
unchanged: helm records each item as its session's from the start,
`update_dream` works (and is refused for an item not ticked), the merge refusal
holds for any item the user did not accept (also after the cutoff, for a "keep
going" session), the run ends when nothing is spendable (a rush of the user's
own wins: the queue is held, bonus members are wrapped up and held now,
keep-going ones are unpinned), and the record feeds sizing.

Start re-checks everything at the tap: the account is everyday and has no run
going (a second tab's tap is refused), each item is still runnable and still
fits the time left. An item whose start fails (no git repository there, a branch
taken) stays `open` and the card says why; the others start.

### When the offer appears, and when it goes

An offer is shown when all hold:

- the account has a spare window (`spareOf`'s rule, preferring the **week** when
  both qualify: the week is where a reset strands the most, and a 5-hour
  window's percent is in other units) whose cutoff is at least **2 hours** away.
  An S item takes an agent 30 to 60 minutes to a PR, and the user may not look
  for half an hour. Once shown, it stays until the cutoff is an hour away, when
  the smallest item no longer fits;
- at least one dream fits (above);
- the account is everyday, signed in, not paused, and has no run going;
- "Spend spare quota by itself" is off (when it is on, the run starts and its
  report says what it picked);
- quiet mode and low battery do not hold;
- it is not snoozed, and the account is not opted out.

It stays until the user acts or it lapses. Opening it does not clear it, as with
an answer (`docs/overview.md` item 7).

- **Not now**, and an offer that lapses unanswered, snooze that account's window
  until the later of its reset and 12 hours from now. Per window, so a snoozed
  5-hour offer never hides the week's.
- **Don't offer for this account** is kept per account in helm.db
  (`spare_offer_holds`) and undone on the Dreams page, which lists the accounts
  not offered for.

### Sizing a pick

An item's estimated cost is a share of the window. With no history it is a
default per size (week: S 3%, M 8%, L 20%; 5-hour window: S 15%, M 40%; an L is
never offered on a 5-hour window). Once the provider has three ended runs with
figures on that kind of window, the cost is the median of each run's use per
unit of size (S 1, M 2.5, L 6 units, from the defaults' ratios) times the item's
units. An item must also fit in time: L needs 4 hours to the cutoff, M 2, S 1.
Picks are taken in order, each if it fits what is left of the budget and the
time, up to 6. An accepted item left at a PR ("land it") costs an S.

The candidates are those a run on that provider could take (`runnableOn`), whose
repository the provider has worked in before: a start in a new one needs the
user's yes to the directory's hooks and settings, which an offer does not ask
for.

### Ordinary work comes first

A spare-quota run never takes priority over ordinary work: sessions the user
starts and agents' children. Ordinary placement ignores runs (README,
placement): a run's sessions are not counted against an account's spare room,
and an account a run paces on is not passed over. Where both want the same
spare, the run yields: a team's queue starts members only as far as the spare
carries more than the ordinary sessions there, and a run's pinned sessions are
refused new children while it does not (`#roomLeftForSpare` in
`src/policies/spare.ts`). That holds for a run helm starts by itself (the
switch, §4). A run the user started (**Spend it**, **Start these**) keeps its
claim on the spare: they chose to spend it on dreams. The spare figure itself
falls as ordinary work spends it, and at nothing spare the run ends (§5).

## 4. The automatic trigger

The switch is "Spend spare quota by itself" on the Dreams page, kept in a
`spare_auto` row, and off until the user turns it on. When it is on, the host
checks once a minute. If an account is spare, no run is going on it, no run on
it ended in the last hour, and the conditions below hold, the host starts the
run itself, issued as helm (so its brief reads as helm's, not the user's), with
`startedBy: "auto"` on its record.

The trigger never fires when:

- quiet mode holds, or low battery holds (`quiet.ts`'s predicate). A run that is
  already going is held by quiet as any family is;
- the Dreams list has no `open` item;
- the account is reserve, paused, signed out, or spending credits;
- 4 runs (`MAX_RUNS_PER_DAY`, by hand or by themselves) started in the last 24
  hours. This is the simple cap on downside.

## 5. The run

**The spender** is one helm session with `role: "spender"`, started in a scratch
directory under the data dir. It runs on the spare account's provider, so its
own thinking is spare quota too. Its brief holds:

- the account, the budget in percent of the window, the cutoff, and the reset;
- the ranked `open` items, each with its kind, size, risk and past history (so
  an unfinished branch is resumed, not redone);
- spend so far for each size, from past runs;
- the rules below.

The spender picks the work and does none of it itself, as orchestrators do. It
uses `spawn_session` with `worktree` in each item's repo. It runs as many
children at once as helm's pace allows (§2, told again at each refresh), and to
choose by **rank first, then fit**: the highest-ranked item it can finish before
the cutoff. It fills the tail with `think` and `review` items, which are small,
safe and need no landing. A `risk: ask` item only gets its design: a pitch
marked for the user, which the next run can build once the user says yes.

**The run stays on its account.** Today a child runs on the automatically picked
everyday account, not its parent's (README, "A reserve account is never chosen
for you"). A spender family is therefore pinned: `spendOn: profile` on the root,
which every child of the family inherits. A family on `spendOn` is never moved
to another account. When that account runs dry, the family stops; it does not
fall over to another account.

**Gemini plans only under a sandbox.** On a Gemini account, the run prefers
`think` and `review` items (designs, critiques, research notes). Those suit it
well and need no writes. On Claude and Codex, `build` items go through the
normal PR flow in a worktree.

**Stopping.** helm stops the run; the spender's own judgment is not relied on
for this. The wrap-up and the hold at the reset are the generic "pause at reset"
deadline (docs/session-groups.md §2): the spender carries one at the reset,
wrapped up at the cutoff, and each bonus-only member one at the cutoff, all kept
on the account's reset as it moves. What is the run's own is the budget, the
record, and the hold when the run used what was spare.

- At the cutoff, helm puts a wrap-up message into every working turn in the
  family: commit to the branch, push, write where you got to with
  `propose_dream`/the item's history, end your turn.
- At the reset, or when `spendable` reaches 0 first (you came back and used the
  account, or the run used its share), helm applies the burn watch's existing
  throttle to the family (`auto`). Nothing more starts, so nothing spends the
  next window. Unfinished items go back to `open` with their branch recorded.
- **Stop** in the usage line, or stopping the root, does the same at once.
- The coordinator's look is told that this family is a spare-quota run with
  budget B. It judges waste against that, not against "what the user typed", and
  its throttle still applies.

**Landing only what the user accepted (the user's call, 2026-12-17).** Quota
that would evaporate may be spent on anything; landing and shipping may not. A
run takes a `safe` build item to a PR: it commits, rebases on origin's main,
runs the checks, pushes and opens the PR with the usual body, and marks the item
`ready` with the PR's link.

- An item the user **accepted** (added it themselves, or tapped Accept) may then
  land by the repo's usual rules: its CLAUDE.md flow, checks green.
- Any other item stops at the open PR. Its Accept stays on the Dreams page
  wherever it is; accepting it then makes it landable, and the next run lands an
  accepted `ready` item (they are in its brief, "left at a PR: land it").
- helm enforces it per item, not by trust: `update_dream` records which session
  works on each item (`session`, else the caller), and the command check refuses
  `gh pr merge` in a run's family unless the session (or its nearest ancestor
  with items) has items and every one is accepted and `safe` (`landRefusal` in
  `spare-run.ts`). The flag is `accepted` on the dream; older rows count as
  accepted only if the user added them.
- The refusal names each held item's id and tells the agent to ask in place:
  `park_until` on `{"kind": "helm", "action": "dream-accepted", "id": …}`. The
  session's own card then shows the item, title and body, with Accept and Drop
  (the same save Dreams' buttons make), so the user need not find it among the
  Dreams; Accept wakes the session, and its merge goes through.
- The user's own word in the session is their Accept too: a message they typed
  there (not one relayed over the bus) whose whole text says to land or merge
  ("land it", "OK, merge PR #12", the Approve of a merge it asked for) accepts
  the session's held items (`saysLand` in `spare-run.ts`). Anything less exact
  ("don't land it yet", a question about merging) accepts nothing.
- That check runs only where helm sees each command before it runs: Claude's
  PreToolUse hook (the driver's `commandCheck` capability). Codex and
  Antigravity turns have no such hook. A Codex or Antigravity command reaches
  helm only if the agent asks permission for it, and whether it asks is up to
  the agent's own sandbox and settings. So a run on one of those accounts takes
  only dreams the user accepted and marked `safe` (`runnableOn`). Whatever it
  merges was landable anyway. With none, no run starts there, by **Spend it** or
  by itself.
- A run's "open" on an item never accepted puts it back to `proposed`.
- An accepted item left at an open PR has **Land it** on the Dreams page: the
  user's tap starts a session of theirs in a worktree of the item's repository,
  which lands the PR by that repository's usual rules, and marks the item done.

Nothing is built on a `risk: ask` item.

**The record.** There is one `spare_runs` row per run: account, window, budget,
the start, the end and why it ended, the window's utilization at start and end,
the root session, and the items with their outcomes. The spender's final message
is marked `report`, and it is what "Last runs" shows. Sizing learns from these
rows. The median spend for each `size` × provider replaces the guess once there
are three samples.

## Guard rails, in one place

- Opt-in. The switch is off until the user turns it on. **Spend it** is always a
  user's press.
- Everyday accounts only. Reserve accounts are excluded in `spare.ts` and in
  `spendOn`, and a family on `spendOn` is never moved or failed over.
- No usage credits. A spender family never gets `overage` allowed, so helm's
  existing stop-on-credits applies.
- Paused accounts, quiet mode and low battery all block a start. Quiet holds a
  run that is already going.
- Hard stops come from helm, not the agent: a cutoff before the reset, a
  throttle at the reset or when nothing is spendable, a daily run cap, one run
  per account.
- `risk: ask` items are only designed and pitched. A `proposed` item may be
  worked on, but never lands until the user accepts it.
- Nothing lands without the user's sign-off, given beforehand (Accept, or the
  user's own item) or later. helm refuses `gh pr merge` in a spender family for
  any session whose items are not all accepted and safe. On a provider whose
  commands helm cannot check, the run is given only accepted, safe items.
  Everything a run did is in `spare_runs`, the root's marked report, and the
  sessions themselves, which the user can open, steer or stop like any other.

## Seed list (helm itself)

All are `repo: helm`. Sources: docs/perf.md "Still worth doing", the Gemini
review, README "Permissions debt", and docs/quiet.md "Known gaps".

| #  | item                                                                                                                                                       | kind   | size | risk                  |
| -- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ---- | --------------------- |
| 1  | Split event bodies out of `events` (`event_bodies`), or at least promote the `json_extract` filter fields to columns (perf #1)                             | build  | M    | ask                   |
| 2  | Fold attention, burn and the bus's undelivered/vet-open sets on append; `listSessions()` with no I/O (perf #2, "derived-state rework")                     | build  | L    | ask                   |
| 3  | Overview diffs over the WebSocket, with sections keyed by id instead of the 40 KB whole (perf #3)                                                          | build  | M    | safe                  |
| 4  | Split `host.ts` / `bus.ts` / `app.ts` along their seams: a folds layer with `apply(record)`, a delivery queue, and watches that own their timers (perf #5) | build  | L    | ask                   |
| 5  | Perf budget for a family and a page through the server (perf #6), and a GitHub Actions run of `deno task check`/`test`                                     | build  | M    | safe (CI wiring: ask) |
| 6  | Self-update rollback: if the new `.deploy` fails its health check after a restart, go back to the last good commit                                         | build  | M    | ask                   |
| 7  | Claims in their own SQLite file, so their writes and backups stay off the event log's                                                                      | build  | M    | ask                   |
| 8  | Schema-checked protocol parsing (zod or a small hand-rolled checker) at the WebSocket and tool-socket boundaries                                           | build  | M    | safe                  |
| 9  | Layering as a test: `src/web` and `src/client` never import the store or a driver; shared types move to `src/shared`                                       | build  | S    | safe                  |
| 10 | Fold less at startup: skip archived sessions' activity folds (perf #4)                                                                                     | build  | S    | safe                  |
| 11 | Quiet's gap: hold heavy commands for Codex and Antigravity, whose turns have no per-command hook (quiet.md "Known gaps")                                   | think  | S    | safe                  |
| 12 | Checkout guard: see commands inside `$(...)` and variables, with tests for each bypass (Permissions debt, "Best-effort")                                   | build  | M    | safe                  |
| 13 | Tool-pipe key: options for not exposing it in the environment, e.g. passing it on an inherited fd (Permissions debt)                                       | think  | S    | safe                  |
| 14 | `agy`'s time limit on long helm tool calls (`wait_for_session`, an open panel): a test plan and findings (Permissions debt, "untested")                    | think  | S    | safe                  |
| 15 | Standing filler: a cross-model review of the last N merged PRs, filing what it finds as `proposed` dreams                                                  | review | S    | safe                  |

## Build order

1. `dreams` table, the Dreams tab, `propose_dream`, **To dreams** on set-aside
   claims, and the seed list.
2. `spare.ts` with tests, the usage line, and **Spend it**, with the run (§5)
   including `spendOn`, the cutoff, the throttle at reset and `spare_runs`.
   Tests use `test/fake-driver.ts`, plus one tiny live run on Gemini.
3. The auto toggle and the daily cap.
4. Sizing from history.

## Decisions (made 2026-12-17)

1. **Headroom.** Decided: 1.25× the busiest stretch of the same length, and
   never less than 10%.
2. **Landing without you.** Decided: nothing lands without the user's sign-off.
   Revised 2026-12-17: an Accept given beforehand is that sign-off, and the item
   lands by the repo's usual rules.
3. **What counts as eligible.** Decided, then revised by the user on 2026-12-17:
   a run may take any item, proposed or accepted, since the quota would
   evaporate anyway; only accepted ones may land.
