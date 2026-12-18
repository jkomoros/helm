# Split host.ts, bus.ts and app.ts along their seams

Status: design for review. No code changes yet. Sibling designs: event bodies
split (#106, `docs/design/event-bodies.md`) and fold derived state on append
(#108, `docs/design/derived-folds.md`).

## Why

`docs/perf.md` ("Still worth doing", #5) asks for this split, and three costs
make it worth doing now:

1. **Perf blame.** A slow fold, sweep or watch shows up in a profile as
   `AgentHost.#onProviderEvent` or `#append`, not as the module at fault. Once
   split, each cost has a module's name on it.
2. **Concurrent sessions.** `host.ts` is the hottest file in the repository. It
   changed in 176 of the 366 commits since 2026-12-01 (`app.ts` in 206, `bus.ts`
   in 80). Nearly every feature PR touches its field list, its constructor and
   `start()`, so two sessions working on unrelated features rebase into each
   other's conflicts.
3. **Tests.** The tick bodies of the host's periodic work are already public and
   tested (`unparkDue`, `checkSpareRuns`, `checkTeams`, `lookAtWatched`). What
   is untested is their _scheduling_: six bare `setInterval`s in
   `AgentHost.start()`, each with its own start condition. That is a small gain,
   and the doc keeps the fix to match (one scheduler table, not a class
   hierarchy).

This is not a rewrite. Every step is a move that preserves behaviour, and each
lands as its own short-lived PR. It was reviewed adversarially against the code.
The review corrected the bus seam, the timer plan and the expected size of
host.ts after the series.

## 1. As it is

Line counts below are at `a7c8073`. Each area is a run of methods next to each
other. They are only roughly grouped by topic.

### `src/host/host.ts`: 12,525 lines, one class `AgentHost` (285 private methods)

| Lines       | Area                                                                              |  ~LOC |
| ----------- | --------------------------------------------------------------------------------- | ----: |
| 1–1271      | imports, config types, constants, free helpers (resume text, held-act text, git)  | 1,270 |
| 1272–1882   | 110 private fields + constructor                                                  |   610 |
| 2072–2617   | `start` / `stop` / resume what a restart cut off; **all 6 `setInterval`s**        |   545 |
| 2617–3153   | kinds, repos, worktrees, folders, profiles, accounts                              |   535 |
| 3153–4025   | derived reads: `listSessions`, `#report`, phase, burn, waits, overview, lifecycle |   870 |
| 4025–4419   | quiet, the lifecycle watch, CI notes                                              |   395 |
| 4419–4930   | `execute` → `#execute` command dispatch (214-line switch)                         |   510 |
| 4930–5227   | claims, templates, dreams                                                         |   300 |
| 5227–6503   | spare quota, teams, offers, pacing                                                | 1,275 |
| 6503–7010   | `#run` (a turn), archive, reap                                                    |   505 |
| 7010–7536   | drivers, models, logins, machines, browser                                        |   525 |
| 7536–8238   | tools, panels, agent calls, context, feedback                                     |   700 |
| 8238–9592   | start/spawn/prompt/message/**`#deliver`**/`#move` a session                       | 1,355 |
| 9592–10118  | marks, decisions, goals, parking                                                  |   525 |
| 10118–10708 | subagents, interrupt, mode and model changes                                      |   590 |
| 10708–11304 | credits, held acts, permission requests, relays                                   |   595 |
| 11304–11672 | provider events (Claude, Codex, ACP), usage                                       |   370 |
| 11672–11920 | **`#append`, `#appendAll`, `#foldOverview`, `#markMoved`**, heal, `#setStatus`    |   250 |
| 11920–12521 | resume queues, limit gate, rank                                                   |   600 |

Shared state that every area reaches into: `this.#store.` (320 uses), `#append`
(65), `#notify` (57), `#now()` (50), `#report` (29), `#setStatus` (27),
`#enqueue` (21), `#unparkFor` (10). Many periodic jobs already live in modules
of their own (`RedCiWatch`, `WaitWatch`, `CpuWatch`, `LoadWatch`,
`LifecycleWatch`, `Coordinator`). Most of them (`RedCiWatch`, `WaitWatch`,
`Quiet`, `KeepAwake`, `LoadWatch`, `CpuWatch`) already own their timers. Six
stanzas in `start()` do not (heal, unpark, login, burn, lifecycle look,
spare/teams). `AgentHost` and `Bus` already take a `now` option.

**The folds today.** `#activity`, `#contextUse` and `#overview` are
`Map<sessionId, Fold>`. They are made lazily on the first read and kept up
inline in `#append`. `#appendAll` keeps up only `#overview`. That is not a gap:
its callers append only `helm.bus.*`, `helm.prompt` and `helm.decided`, none of
which the activity or context folds read (`ACTIVITY_KINDS` in `tasks.ts`,
`aboutContext` in `context.ts`). One entry point applies both paths uniformly,
which is a no-op by kind today. Attention, burn, waits, phase and the bus's
undelivered and vet-open sets are recomputed from the log on each `#report`
(perf.md #2).

### `src/host/bus.ts`: 6,348 lines, class `Bus` (1320–6200)

| Lines     | Area                                                                                                        |  ~LOC |
| --------- | ----------------------------------------------------------------------------------------------------------- | ----: |
| 1–1320    | `BusPort`, mode-width rules, `busInstructions` (350), envelope                                              | 1,320 |
| 1376–2212 | `toolsFor`: tool schemas                                                                                    |   840 |
| 2212–4715 | tool handlers (`#spawn`, `#send`, `#relay`, `#wait`, marks, park, archive…)                                 | 2,500 |
| 4715–4913 | vets and held proposals                                                                                     |   200 |
| 4913–5372 | limits: budget, progress, burn (`checkBurn`, `throttle`)                                                    |   460 |
| 5372–5810 | **delivery**: `delivered`, `#unread`, `#owed`, `give`, `gives`, `flushAll`, `#flushLater`, `#held`, `#give` |   440 |
| 5810–6200 | turn end, reports, adoption, recover, stop                                                                  |   390 |

`Bus` talks to the host only through `BusPort` (149 `this.#port.` uses). That is
already the right shape. Delivery is less separable than it looks. The read side
(`#unread`, `#owed`, `#acked`, `#takenHere`, over `store.undeliveredBus` and
`busReceived`) is pure. But `#acked`, `#unread` and `#flushLater` are also used
by `#send`, wait and turn-end. `#giving` is read by `#flying` for waits.
`#graceTimers` belong to the turn-end report path. `#give` calls policy:
`#held`, `#park(#root)`, `#askUser` (which appends a vet), `#hasTools`,
`port.standingNote` and `busEnvelope`.

### `src/client/app.ts`: 10,959 lines, one Lit element `HelmApp`

| Lines      | Area                                                  |  ~LOC |
| ---------- | ----------------------------------------------------- | ----: |
| 414–1015   | ~130 fields, constructor                              |   600 |
| 1015–1319  | `#onMessage`: the socket's reducer into page state    |   305 |
| 1319–2205  | routing, keyboard, rail focus                         |   890 |
| 2205–2857  | switcher, help, banners                               |   650 |
| 2857–3914  | start, send, comments, feedback, interrupt panels     | 1,050 |
| 3914–5786  | sidebar: rows, teams, needs, menus, archive, park     | 1,870 |
| 5786–6738  | limits, usage, forecast, load views                   |   950 |
| 6738–8320  | new session form, templates, quick route, folder pick | 1,580 |
| 8320–9338  | Needs you and decision cards                          | 1,020 |
| 9338–9729  | model and account selects                             |   390 |
| 9729–10935 | session view, overview, details, subagents            | 1,200 |

Pure models have already been pulled out (`session-model.ts`,
`overview-model.ts`, `held-model.ts`, `*-view.ts`). What remains is rendering
that reads `this.#…` state directly, and `requestUpdate()` (130 calls).

## 2. Proposed modules

### Folds: `src/host/folds.ts` (owned by #108)

This is the same seam as `docs/design/derived-folds.md` (#108) §2, not a
competing one. Its interface is #108's (`FoldDef` entries, `of(def, id)`,
`apply(record)` returning the names that changed, `drop`); this doc defines none
of its own. Decided with #108, for reasons in the code:

- **The store calls `apply`** after its append transaction commits, and on
  `setSeen`. The deciding reasons are on the read side: `Bus` reads
  `port.store.attention`, `undeliveredBus` and `busVetsOpen` directly (bus.ts
  2329, 5433, 5519, 5723, …), and attention changes on `setSeen`, which is not
  an append.
- The host constructs `Folds` and injects it into `Store`. The change set comes
  back with the record, from `appendEvent` / `appendEvents`. The host keeps the
  reaction (`#notify`, `#setStatus`, `#unparkFor`, the family spread of
  `BUS_PARKED`/`BUS_REFILLED` via `#below`) and keeps today's order: the `event`
  push first, then `session` rows.
- A fold that depends on the session row (`#contextOf` rebuilds when the
  provider changes, host.ts 3170) gets it from its `FoldDef`, not the host.
- Moving `#activity`, `#contextUse`, `#overview` in is #108's step 5. It comes
  **after #108 steps 1–4**, and is a pure move: applying them on `#appendAll` is
  a no-op by kind today (§1), so there is no behaviour change to test for.

### Host timers: one scheduler table, not a `Watch` hierarchy

The tick bodies are already public, tested, and stay in host.ts. Only the six
`setInterval` stanzas in `start()` move, into a table run by one small scheduler
that takes the host's existing `now` and an injectable timer pair:

```ts
interface Timers {
  every(ms: number, fn: () => void): () => void;
}
interface Periodic {
  name: string;
  every: number;
  firstNow: boolean;
  when(): boolean;
  run(): void | Promise<void>;
}
function schedule(timers: Timers, jobs: Periodic[]): () => void; // returns stop
```

Each row keeps exactly what `start()` does today:

| Job            | Starts when                                    | First tick                      | Errors                 |
| -------------- | ---------------------------------------------- | ------------------------------- | ---------------------- |
| heal           | not a trial start                              | synchronously, then every 5 min | not caught             |
| unpark         | not a trial start                              | synchronously, then every 30 s  | not caught             |
| login recheck  | after resume (skipped if `!resumeInterrupted`) | after 10 min                    | not caught             |
| burn           | as above, and a bus exists                     | after 60 s                      | caught, logged         |
| lifecycle look | as above, and `lifecycleWatch.max > 0`         | after 30 s                      | promise unhandled      |
| spare + teams  | as above                                       | after its interval              | caught per job, logged |

The scheduler does **not** catch. Wrapping each job's errors the same way would
change crash behaviour: there is no global handler, so an uncaught timer error
ends the process and launchd restarts it. If that should change, that is its own
logic PR. That the four later jobs never start when `resumeInterrupted` is off
looks like a latent bug. Keep it in the move, and raise it separately.

Tests use `@std/testing/time`'s `FakeTime` rather than a new fake clock. They
pin each row's condition, first tick and interval.

### Bus: extract the ledger reader first

The pure read side moves to `src/host/bus-ledger.ts`: `unread`, `owed`, `acked`,
and the `takenHere` set, over `store.undeliveredBus` and `busReceived`. `Bus`
calls it from `#send`, wait, turn-end and `give`. `#give`, `#giving` and
`#graceTimers` stay in `Bus`, because they carry policy (vets, parking,
`#askUser`, envelopes) and the wait and report paths. Moving `give` out would
need a port of about eight methods, which is a sign it belongs where it is.
Independent later candidates: `toolsFor` plus `busInstructions` (`bus-tools.ts`,
about 1,200 lines of schemas and text) and the limits (`bus-limits.ts`).

### `app.ts`: the page

The same move four times. A render area becomes a function module that takes a
narrow `ctx` (state read-only, plus callbacks), as the `*-view.ts` modules
already do. `HelmApp` keeps the state, `#onMessage` (the page's single reducer),
routing and `requestUpdate`.

1. `limits-view.ts` (5786–6738): usage, forecast, load. It only reads.
2. `decisions-view.ts` (8320–9338): Needs you cards.
3. `new-session-view.ts` (6738–8320): form, templates, quick route.
4. `sidebar-view.ts` (3914–5786): the largest, done last.

### What stays in `host.ts`, and how much it shrinks

`AgentHost` stays the `HostApi` façade and the policy. It keeps lifecycle,
command dispatch, the session verbs, provider-event intake, the reaction to fold
changes, the tick bodies and the per-session `#enqueue` chain. This series takes
only about 300 lines out of host.ts: the fold accessors and plumbing, and the
timer stanzas. Expect about 12.2k lines afterwards. Its real wins are the folds
seam (perf) and smaller `bus.ts` and `app.ts` files. A host.ts that is actually
smaller, with fewer conflicts, needs later cuts by the same pattern, in order of
churn: spare/teams/offers (5227–6503, 1,275 lines), then held acts and
permissions (10708–11304). Each would get a design note of its own.

## 3. PR sequence

Each PR is one mechanical move or one logic change, never both. Each one passes
`deno task check` and `deno task test` unchanged, except for tests the PR adds.

| #   | PR                                                        | Kind   | Checked by                                                                                                         |
| --- | --------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------ |
| 1   | Scheduler table for the six host timers                   | move   | existing `host_test`, `host_login_test`, `park_test`, `lifecycle_watch_test`; new `FakeTime` test pinning each row |
| 2   | #108 steps 1–4, then step 5 (existing folds into `Folds`) | #108's | #108's plan; step 5 is a pure move under its check mode                                                            |
| 3   | `bus-ledger.ts`                                           | move   | the ~20 `bus_*_test.ts` files unchanged                                                                            |
| 4–7 | `app.ts` views, one PR each                               | move   | `deno task check`, page tests, a screenshot of each moved area                                                     |

PRs 1, 3 and 4–7 touch different code and can go in any order. Step 5 of PR 2
waits for #108's steps 1–4. The session that writes each PR merges it once its
checks pass, as is usual for helm PRs.

## 4. Risks

- **Conflicts on a hot file.** host.ts changes in about half of all commits.
  Keep each move PR mechanical: cut and paste, and forward the call sites, with
  no renames or prose in the same diff. Write its steps in the PR body so it can
  be **redone on a fresh main, not rebased**. Land it within an hour or two.
- **Lost behaviour in a move.** The scheduler table above is the inventory to
  check against. The `FakeTime` tests pin it, including the uncaught-error and
  resume-skip quirks that a tidy-up would otherwise "fix" silently.
- **Two designs, one seam.** `Folds` is #108's. If its interface changes, this
  doc follows.
- **Indirection for its own sake.** A cut that needs a port of more than a few
  methods (like `give` above) is a sign the code belongs where it is. Leave it.
