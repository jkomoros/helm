# Performance: the 2026-12-16 deep dive

On 2026-12-16 the user saw switching sessions become very slow, and helm's Deno
process sat at about 96% CPU all the time. This note records what that turned
out to be, what was fixed, how it was measured, and what is still worth doing.

## Measuring without touching the live helm

- **The live process.** Find it with `ps`, then use `top -l 2 -pid <pid>` and
  `sample <pid> 10`. All of this is read-only. Most samples sat in SQLite's
  `pread`.
- **The database.** Open it read-only to count:
  `sqlite3 "file:<helm>/data/helm.db?mode=ro"`. It was 358 MB, holding 160
  sessions and 78,499 events. Of that, 240 MB was raw `native` JSON, and
  `tool_result` events alone were 172 MB. The orchestrator's own log was 10.5k
  events and 48 MB.
- **Reproducing it.** Copy the database read-only first:
  `sqlite3 "file:…?mode=ro" ".backup /tmp/helm-perf/helm.db"`. Then run a real
  `AgentHost` on the copy with `FakeDriver`s, so no agent runs and no quota is
  spent:
  - `scripts/perf-harness.ts <dataDir> [idleSeconds]` times startup,
    `listSessions`, the hello payload and session switches, then idle CPU.
  - `scripts/perf-replay.ts <dataDir> <sessionId> [events]` replays a session's
    own recent provider events into it, with a page open on it. It reports CPU
    per event and the bytes sent to the page, by type.
  - Add `--cpu-prof --cpu-prof-dir=…` to either one to get a V8 profile.

## Root cause

**The events table had no statistics, so SQLite never used `events_by_kind`.**

The primary key is `(session_id, seq)`. With no `sqlite_stat1`, SQLite 3.53
plans every `WHERE session_id = ? AND kind = ? ORDER BY seq` through that
primary key. It walks the session's whole log backwards and checks `kind` on
each row. The table is `WITHOUT ROWID`, so every row it walks drags its
megabytes of tool output through the page cache. SQLite's default page cache is
2 MB, so all of that came back through `pread` each time.

On the orchestrator, one lookup of a kind the log does not have (for example
`helm.bus.burn.ok` in `burnFlag`) took 58 ms. `undeliveredBus` took 600 ms: it
is a correlated `NOT EXISTS` over `json_extract`, so every row it walked set off
another full walk.

The host runs these lookups on every provider event:

- `bus.statusChanged`, then `#flushLater`, then `undeliveredBus`;
- `#report`, then `#burnOf`, `#attentionOf` and `#busVets`, for every `session`
  notification.

A busy session therefore cost **111 ms of CPU per event**. One streaming
orchestrator was enough to saturate a core, and session switches queued behind
that work.

## What was fixed

| PR      | change                                                                                                                          | measured on a copy of the live db                                                                                                                             |
| ------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| #62     | `PRAGMA optimize = 0x10002` (with `analysis_limit`) and a 64 MB page cache when `Store` opens                                   | CPU per event on the orchestrator 111 → 5.0 ms. `host.start` 1.4 s → 0.34 s. Hello payload 290 → 12 ms. Session switch (`eventsTail` plus overview) 9 → 2 ms. |
| this PR | `undeliveredBus` and `busVetsOpen` become three index reads joined in JS, no longer correlated `NOT EXISTS` over `json_extract` | CPU per event 5.0 → 1.4 ms                                                                                                                                    |

Overall, a replay of 300 of the orchestrator's events took 36.3 s of wall time
before and 0.9 s after. The live process went from 87–97% CPU to 1–5% once it
was running #62.

The first start after #62 analyses the database once, in about 1.3 s. Later
starts spend about 5 ms checking, and re-analyse a table only once it has grown
tenfold.

## Follow-up: holding the fix, and the page

The PR after #65 did three things:

- **Statistics that cannot go missing.**
  - When `events` has no statistics yet (a new file, or a copy that lost them),
    `Store` seeds `sqlite_stat1` with those of a long log. Real ones replace
    them once `optimize` gets to the table.
  - A test checks `EXPLAIN QUERY PLAN` for a lookup by kind, on a new file and
    on one whose statistics were deleted.
- **Overview pushes coalesced.** The server now sends a changed overview at most
  once per 150 ms. Before, it put together and sent the whole overview (about 15
  KB for the orchestrator's family) on about 60% of that session's events.
- **The page, measured.**
  - `scripts/perf-serve.ts` serves the page from a copy of the database, with
    fake providers.
  - A fresh headless Chrome, driven over CDP, switched through the 15 newest
    sessions twice, the orchestrator included.
  - The page's CPU came to about 0.65 s for 30 switches, some 20 ms each. No
    single task ran longer than 50 ms.
  - Switching was slow because the host was saturated, not because of rendering.

## Follow-up: a CPU budget in the tests, and the link scan

The PR after #67 did three things:

- **A CPU budget in the tests.**
  - `test/perf_budget_test.ts` builds a session log of 6,000 events (mostly 8 KB
    tool results, plus 200 bus messages). It plays 20 turns into it and fails
    above 10 ms of CPU per event.
  - With the statistics removed, as before #62, it measures about 30 ms and
    fails. Fixed, it measures about 1.8 ms.
- **The link scan reads only what is new.**
  - The budget test showed one more cost that grows with the log: at every
    turn's end, the lifecycle watch searched every assistant message and tool
    result in the session for `github.com/`, with `instr(native, …)`. The
    details rail did the same on each look, and so did the red-CI check.
  - On the orchestrator that search took 81 ms. The host now keeps each
    session's linked pull requests and searches only what was appended since its
    last look: 0.01 ms.
  - The test went from 6.9 to 1.8 ms per event.
- **Session rows throttled.** A session's row now goes to the pages at once,
  then at most once per 150 ms while it keeps changing, the newest winning.

## Follow-up: a family, a page, and CI

`test/perf_budget_test.ts` gained two budgets, and the suite now runs on GitHub
Actions (`.github/workflows/check.yml`) on every pull request and push to main.

- **A family.** An orchestrator with five children, on long logs (3,000 events
  for the orchestrator, 800 for each child, mostly 8 KB tool output). Each
  round, the orchestrator works and briefs every child; each child works and
  reports; a plan-mode child's word to a sibling is held for the user's yes and
  let pass; the orchestrator takes the reports. Four rounds, turn by turn.
  - It measures about 3.2 ms of CPU per event, and fails above 10.
  - With the statistics seed removed from `Store` (an in-memory store has no
    `optimize` to fall back on), it measures about 18 ms and fails.
- **A page.** The same family, with the real server in-process and a WebSocket
  open on the orchestrator. Two rounds, with a pause after each turn ends longer
  than the server's 150 ms coalescing, so each turn's overview and rows go out
  as they would at a human pace. Children's reports are report-sized (1.5 KB).
  - Before overview diffs (#107) it was sent about 2,340 bytes per provider
    event (events 72 KB, session rows 52 KB, overviews 105 KB over 98 events).
    With them, about 1,600 (overview diffs 32 KB). It fails above 2,000, which
    whole overviews would cross again. Bytes hardly depend on the machine, so
    this budget is tight.
  - Before #107, with overview coalescing off (`OVERVIEW_COALESCE_MS = 0`), it
    was sent about 4,470 bytes per event. With diffs that is about 1,900: small
    diffs make coalescing matter less.
  - CPU, for the server and the socket reading it back, is about 3.5 ms per
    event, against a budget of 15.

## 2026-12-25: pages dropping under load

With dozens of sessions working, an orchestrator with many children, and an
update that had passed its checks waiting for them to finish, the page kept
losing its connection and nothing could be commanded until helm was restarted.

helm is one process with one event loop. While anything holds the loop, no page
is answered. A page pings when a command goes unanswered for 5 s or the window
is focused, and took a socket that stayed silent for 4 s as dead. So any stall
of about 4 s dropped every page, and each reconnect asked a helm that was
already behind for a whole greeting (every session's row, the limits, the
claims).

### What held the loop

Found by a `sample` of the process, by watching the programs it started, and by
reading what runs on each notification.

| what                                                                                                                                                  | how long                                                                              |
| ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| The copy of the database for an update's trial start: `node:sqlite`'s `backup()` on the store's own connection runs to the end before any timer fires | 4.5 s for a 400 MB file, so several times that for helm's own, once per commit landed |
| The updater, on every notification of the orchestrator's or a child's row: `git rev-parse HEAD`, run and waited for                                   | tens of milliseconds each under load, many times a second                             |
| The same, while an update was ready or being checked: the host's whole list of sessions, put together about six times per notification                | about 0.2 s per list on 450 sessions, so over a second per notification               |
| `git worktree add` for a session started in a new worktree, run and waited for                                                                        | 4 s seen, in a large repository on a loaded machine                                   |
| `git status` of helm's own checkout, three programs run and waited for, every 15 s                                                                    | tens to hundreds of milliseconds                                                      |
| `/api/v1`: needs and the pool, each from the whole list of sessions, for every client on every session notification                                   | two more lists per notification, with a client attached (not measured)                |

The `sample`, taken on a helm three minutes old: the main thread was busy for
35% of the time, and 60% of that was inside `wait4` and `posix_spawn`, which is
a program being run and waited for.

### What changed

- **The database is copied on a thread of its own** (`src/host/store-copy.ts`):
  a worker opens the file read-only and backs it up in one step. The same 400 MB
  copy, with helm writing all the while, held the loop for at most 0.16 s.
- **The updater keeps what it needs.** It keeps each session's row from the
  notifications, as a page does, and asks the host for its list once. The
  checkout's commit is what a watch of it last read (`headWatch` in
  `src/version.ts`): git's own log of HEAD moving, and the 15 s look behind it.
  From the checkout, it is read afresh once, just before a restart.
- **No slow program is waited for on the loop.** A session's worktree is made
  with `makeWorktree` and helm's checkout is looked at with `lookAtCheckout`
  (`src/host/checkout.ts`), both awaited. Worktrees are made one at a time per
  repository. `test/no_sync_subprocess_test.ts` lists every place that still
  runs a program and waits, with why, and fails when one is added.
- **`/api/v1` gathers its pushes**: needs and the pool go out at most once per
  100 ms.
- **The log says when the loop was held** (`src/host/loop-watch.ts`): one stall
  of a second or more, and any minute in which the loop was held for a quarter
  of the time. A program still run and waited for is named if it took a quarter
  of a second.
- **A page doubts a silent socket; it does not drop it**
  (`src/client/connection.ts`). An unanswered ping cannot tell a dead socket
  from a helm that is busy. The page keeps the socket and tries a second beside
  it. If helm speaks on the first, it was slow: nothing was lost and nothing is
  asked again. If the second opens first, the first was dead (a phone that
  changed network) and the second replaces it. If neither does in 4 s, the page
  says it is reconnecting.

### Measured

`scripts/load-check.ts` plays the shape on fake providers: 450 sessions at rest,
an orchestrator with 20 children all working (100 provider events a second asked
for), an update agreed for when helm is idle, and a page's socket on a thread of
its own, pinging and sending a command ten times a second. On a machine whose
load average was about 50 at the time:

|                          | before   | after  |
| ------------------------ | -------- | ------ |
| provider events handled  | 2 /s     | 67 /s  |
| ping answered, median    | 736 ms   | 0 ms   |
| ping answered, slowest   | 3,347 ms | 211 ms |
| command answered, median | 736 ms   | 2 ms   |

The sessions there have empty logs; real ones cost more per row, so the "before"
was worse in life. `test/deploy_test.ts` holds the updater to no listing of
sessions per notification.

### Not done

- **A front door on its own thread.** A worker that owns the listener and the
  sockets could answer pings and take commands in whatever state the main loop
  is in, passing each frame on as text. That is real pre-emption, where the
  above is only "nothing holds the loop long". It moves `authorize()`, every
  route and the sockets' backpressure to another thread, so it waits until the
  log shows stalls the cheaper work did not remove.
- **`listSessions()` is still every session's whole row**, archived ones
  included, at about 0.2 s for 450 (item 2 below). A greeting pays it on each
  new socket.
- **The backup process reads the whole database in one transaction** every five
  minutes, in which the write-ahead log cannot be checkpointed; the commit that
  follows pays for the backlog on the loop.
- **helm's process has no priority over the agents' own programs.** With the
  machine's load at twice its cores, even starting a program took the loop a
  while.

## Still worth doing, ranked

1. **Move the bodies out of the index's way.** Done:
   docs/design/event-bodies.md. Bodies live in `event_bodies`, and `events`
   keeps `native_type` and `message_id` for the bus's lookups. `host.start` on
   the live copy went from 4.3–4.8 s to about 1 s.
2. **Fold derived state on append, don't query it on read.**
   - `#report` runs several log queries per session per notification: attention,
     burn, bus vets, wait, phase.
   - The host already keeps incremental folds (`#activity`, `#contextUse`,
     `#overview`). Move attention, burn and the bus's undelivered and vet-open
     sets into the same pattern: built once from the log, then updated by
     `#append`.
   - After that, `listSessions()` (143 ms cold, about 10 ms warm, for 160
     sessions) and every `session` notification cost no I/O.
3. **Send the page less.**
   - The orchestrator's overview is about 15 KB, and the page is sent it again
     on about 60% of that session's events. That came to 2.7 MB of overviews for
     300 events, against 2.2 MB for the events themselves.
   - Overviews and `session` rows are now coalesced (above).
   - The orchestrator's overview has since grown to about 40 KB: 27 KB of member
     reports and 12 KB of mark text.
   - Done: after the first, the open page is sent `overview-diff`s
     (`src/web/overview-diff.ts`): top-level fields that changed, and lists
     keyed by `id`, `sessionId`, `seq` or `label` as their new order plus only
     the items that changed. Each diff names the version it applies to; a page
     that does not hold it asks for the whole overview again. On a copy of the
     live db, `perf-replay.ts` over 300 events (uncoalesced, so an upper bound
     either way): the orchestrator's overviews (167 sends of about 13.5 KB) fell
     from 2250 KiB to 164 KiB; a planning session's (27 sends of about 33 KB)
     from 906 KiB to 69 KiB. Sends that would repeat the last overview now go
     not at all.
4. **Fold less at startup.** Done (December 2026). `host.start` folded activity
   (`eventsAbout`) for every session, archived ones included, to record tasks a
   restart cut off; the first `listSessions()` then folded every archived
   session's context too.
   - Now start skips the fold of an archived session at rest (not working,
     waiting or listening, so not resumed). Its row lists no activity and no
     context until it is first needed: opened (`sessionOverview`, which sends
     its row again), unarchived, or written to. Only then is what the restart
     cut off recorded, before any newer event, so the log reads as before.
   - An archived session can still have a running task (archiving does not stop
     its own process), which is why the cut-off is deferred, not dropped.
   - On a copy of the live database (449 sessions, 383 archived, 250k events,
     1.1 GB), median of two runs each, OS cache warm:

     | step           | before  | after  |
     | -------------- | ------- | ------ |
     | `host.start`   | 1360 ms | 490 ms |
     | `listSessions` | 540 ms  | 220 ms |

     With the file cold in the OS cache, start was 43 s before and 21–27 s
     after: `eventsAbout`'s outer query walks a session's whole primary key (the
     `OR … IN (calls)` keeps it off `events_by_kind`), dragging its tool output
     through the cache. That is #1's problem; the live sessions' folds still pay
     it.
5. **Split `host.ts` (7.6k lines) and `bus.ts` (4.9k).**
   - Split along their seams:
     - the derived-state folds (activity, context, overview, attention, burn) as
       one layer with a single `apply(record)` entry;
     - the bus's delivery queue;
     - the periodic watches (burn, red CI, self-park, heal, claims).
   - Each watch should own its timer and be testable alone with a fake clock.
   - Then a perf problem shows up as one module's cost, not as
     `#onProviderEvent`.
6. ~~**Widen the CPU budget.**~~ Done: see "Follow-up: a family, a page, and CI"
   below.

The periodic host work listed in the brief was checked for this problem:

- burn watch;
- coordinator;
- red-CI;
- self-park probes;
- forecast;
- heal sweep;
- deploy-dir checks;
- claims.

With the fake providers, a host idle on the full copy used 0.7–0.9% CPU. None of
these timers was the cause. Their cost was the slow lookups above, and those are
fixed.
