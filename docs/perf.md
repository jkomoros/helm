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

## Still worth doing, ranked

1. **Move the bodies out of the index's way.** `native` holds 240 MB, mostly
   tool output. Anything that scans a session's rows (`eventsAbout`,
   `eventsContaining`'s `instr(native, …)`, `contextEvents`'s `json_extract`)
   drags it along.
   - Split the table into `events` (the metadata columns plus small derived
     columns such as `message_id`) and
     `event_bodies (session_id, seq,
     native)`.
   - Or at least pull the `json_extract` fields that queries filter on
     (`messageId`, `delivery`, `allow`, `$.type`) into real columns, filled on
     append.
   - The log stays append-only either way; this changes the physical layout, not
     the record.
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
   - Overviews are now coalesced (above). `session` rows, about 5 KB each for
     the orchestrator, are not yet.
   - Send a diff (sections keyed by id) rather than the whole overview.
4. **Fold less at startup.** `host.start` folds activity (`eventsAbout`) for all
   160 sessions, archived ones included, for about 290 ms. It needs the folds to
   record tasks a restart cut off, so this is low on the list.
5. **Split `host.ts` (7.6k lines) and `bus.ts` (4.9k).**
   - Split along their seams:
     - the derived-state folds (activity, context, overview, attention, burn) as
       one layer with a single `apply(record)` entry;
     - the bus's delivery queue;
     - the periodic watches (burn, red CI, self-park, heal, claims).
   - Each watch should own its timer and be testable alone with a fake clock.
   - Then a perf problem shows up as one module's cost, not as
     `#onProviderEvent`.
6. **A perf budget in CI.** Run `perf-replay` against a synthetic seeded
   database (a few thousand events, large tool results) and fail the build if
   CPU per event rises past a fixed bound. Today's regression came in through
   ordinary feature work, with no signal until the user felt it.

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
