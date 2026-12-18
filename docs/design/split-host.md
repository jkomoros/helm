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
3. **Tests.** The periodic work (burn, heal, unpark, login recheck, lifecycle
   watch, spare runs and teams) is driven by bare `setInterval`s in
   `AgentHost.start()`. It can only be tested through a whole host and real
   time. A watch that owns its timer and takes a clock can be tested alone, in
   milliseconds.

This is not a rewrite. Every step is a move that preserves behaviour, and each
lands as its own short-lived PR.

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
`LifecycleWatch`, `Coordinator`). Only `RedCiWatch` owns its timer. The others
are ticked from `start()`.

**The folds today.** `#activity`, `#contextUse` and `#overview` are
`Map<sessionId, Fold>`. They are made lazily on the first read and kept up
inline in `#append`. `#appendAll` keeps up only `#overview`, so bus appends skip
activity and context: that latent gap is one reason for a single entry point.
Attention, burn, waits, phase and the bus's undelivered and vet-open sets are
recomputed from the log on each `#report` (perf.md #2).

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
already the right shape. The delivery queue's state is `#giving`, `#takenHere`
and `#graceTimers`, plus the log (`store.undeliveredBus`, `busReceived`). Its
callers are the tool handlers (`#send`, `#wait`) and `turnEnded` /
`statusChanged`.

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

### Folds: `src/host/folds.ts` (shared with #108)

This is **the same seam as `derived-folds.md`, not a competing one**. #108 owns
its shape. Agreed with that session:

```ts
class Folds {
  constructor(store: FoldSource /* reads the log to build a fold lazily */);
  apply(record: EventRecord): FoldChange; // { session?, context?, overview?, attention?, ... }
  activityOf(id): SessionActivity;
  contextOf(id): ContextFold;
  overviewOf(id): OverviewFold; // + attention, burn, undelivered, vetsOpen (#108)
  forget(id): void; // archive, move
}
```

- The **store** calls `folds.apply(record)` after its append transaction commits
  (`appendEvent`, `appendEvents`, `setSeen`). No append path can skip it, and
  the bus's ~25 `store.attention` / `undeliveredBus` / `busVetsOpen` reads keep
  their signatures. The host gets the `FoldChange` back and decides what to push
  (`#notify`, `#setStatus`, `#unparkFor`). That is the policy part of `#append`
  / `#markMoved` that stays in the host.
- This split moves only the three folds that already exist (it is #108's step
  5). Attention, burn and the bus sets land in the same module as #108's own
  PRs.

### Bus delivery queue: `src/host/bus-delivery.ts`

```ts
class Delivery {
  constructor(port: BusPort, held: HeldCheck, now: () => number);
  give(sessionId, again?): Promise<void>;
  gives(sessionId, again?): boolean;
  delivered(sessionId, messageId, taken?): void;
  flushAll(): void;
  flushLater(sessionId): void;
  stop(): void; // clears the grace timers
}
```

The state that moves is `#giving`, `#takenHere`, `#graceTimers`, `#unread`,
`#owed`, `#acked` and `#give`. `#held` (the vetting rules) stays in `Bus` and is
passed in as `HeldCheck`, so delivery is mechanism and `Bus` stays policy. `Bus`
keeps its public `give` / `delivered` / `flushAll` as one-line forwards, so
neither the host nor the tests change. Later, independent PRs could take
`toolsFor` with `busInstructions` (`bus-tools.ts`, about 1,200 lines of schemas
and text) and the limits (`bus-limits.ts`) out the same way.

### Periodic watches: `src/host/watches/`

There is one small contract, modelled on `RedCiWatch`:

```ts
interface Clock {
  now(): number;
  every(ms, fn): Stop;
  after(ms, fn): Stop;
}
abstract class Watch {
  constructor(clock: Clock, every: number);
  start(): void;
  stop(): void; // owns its timer
  abstract tick(): void | Promise<void>; // try/catch + console.error once, here
}
```

`systemClock` is used in production. `test/fake-clock.ts` (new) provides
`advance(ms)`, which runs the timers that are due, in order.

One `Watch` replaces each `setInterval` in `start()`: `LoginRecheck`,
`BurnWatch` (calls `bus.checkBurn`), `HealSweep`, `UnparkSweep`,
`LifecycleLook`, and `SpareTick` (spare runs plus teams). Each takes a narrow
port (the two or three host methods it calls), not the host. `start()` then
becomes a list of `watch.start()` calls, and `stop()` loops over the watches.
`RedCiWatch`, the coordinator and `CpuWatch` adopt the `Clock` when they are
next touched, not in this series.

### `app.ts`: the page

The same move four times: a render area becomes a function module that takes a
narrow `ctx` object (state read-only, plus callbacks), as the `*-view.ts`
modules already do. `HelmApp` keeps the state, `#onMessage`, routing and
`requestUpdate`.

1. `limits-view.ts` (5786–6738): usage, forecast, load. It is pure reading.
2. `decisions-view.ts` (8320–9338): Needs you cards.
3. `new-session-view.ts` (6738–8320): form, templates, quick route.
4. `sidebar-view.ts` (3914–5786): the largest, done last.

`#onMessage` stays in `HelmApp`: it is the page's single reducer, which is the
right seam already.

### What stays in `host.ts`

`AgentHost` stays the `HostApi` façade and the policy. It keeps lifecycle
(`start`/`stop`/resume), command dispatch, the session verbs (start, spawn,
prompt, deliver, move, archive), provider-event intake, and the reaction to a
`FoldChange`. It keeps the per-session `#enqueue` chain too: host delivery
(`#deliver`) is the turn machinery, not the bus's queue. The goal is under about
9k lines after this series. Further cuts (spare/teams/offers at 1,275 lines,
held acts and permissions at 595) are good later candidates by the same pattern,
and are out of scope here.

## 3. PR sequence

Each PR is one mechanical move, or one logic change, never both. Each one passes
`deno task check` and `deno task test` unchanged, except for tests the PR adds.

| #   | PR                                                                          | Kind     | Checked by                                                                                                                                                   |
| --- | --------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | `Clock` + `Watch` + `test/fake-clock.ts`; no callers                        | new code | new `watch_test.ts`: start, tick, stop, error isolation                                                                                                      |
| 2   | Move the 6 `setInterval`s into `Watch`es; `start()`/`stop()` loop           | move     | existing `host_test`, `host_login_test`, `lifecycle_watch_test`; new fake-clock test per watch (e.g. `UnparkSweep` wakes a due park after `advance(30_000)`) |
| 3   | `folds.ts` with the 3 existing folds; the store calls `apply` (#108 step 5) | move     | `host_test`, `perf_budget_test`; the `#appendAll` gap closing is the one behaviour change, called out in its own commit with a test                          |
| 4…  | Attention, burn, bus sets into `Folds`                                      | logic    | #108's own plan                                                                                                                                              |
| 5   | `bus-delivery.ts`                                                           | move     | all `bus_*_test.ts` (about 20 files) unchanged                                                                                                               |
| 6–9 | `app.ts` views, one PR each                                                 | move     | `deno task check`, page tests, a screenshot of each moved area                                                                                               |

PRs 1–2, 3 and 5 touch different code and can run in parallel. PR 3 waits for
#108 to be approved, not implemented. The page PRs are independent of all the
others.

## 4. Risks

- **Conflicts on a hot file.** host.ts changes in about half of all commits. A
  move PR that lives a day will conflict. To prevent that:
  - Make each move PR mechanically: cut and paste, and forward the call sites.
    Write no prose and no renames in the same PR. Keep the script or steps in
    the PR body so it can be **redone** on a fresh main rather than rebased.
  - Open it, run the checks and merge within an hour or two. Announce it on the
    bus (a short message to live helm sessions) just before it merges, so that
    in-flight sessions rebase once.
  - Order the work by how often each area churns: watches and folds first, since
    they are small and rarely edited, and the spare/teams area (which churns
    most) not in this series.
- **Lost behaviour in a move.** Some timers swallow errors and others do not.
  `Watch.tick` keeps each original `try/catch` as it is. PR 2's fake-clock tests
  pin each watch's interval and first-tick timing, as `start()` has them today.
- **Two designs, one seam.** If #108 changes `Folds`' interface, this doc
  follows it. PR 3 is #108's step 5, not a separate design.
- **Indirection.** A narrow port per watch adds a few interfaces. The cost is
  worth it only if each port stays at 2–4 methods. A watch that needs more of
  the host is a sign it belongs in the host.

## Open questions

1. Should the folds' `apply` be called by the store (as agreed with #108), or by
   a host-owned append wrapper? This doc goes with the store.
2. Should the move PRs land without review, as mechanical moves, and be merged
   by the session as soon as checks pass?
