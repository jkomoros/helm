# Splitting event bodies out of the events table

Status: built (2026-12-18), as designed, in one PR rather than three.
docs/perf.md, "Still worth doing" #1.

## As built, on a copy of the live database (1.25 GB, 490 sessions)

- **The migration.** `Store` moved the bodies in 19.6 s, then compacted the file
  in 9.9 s: 29.6 s in all, once. The file went from 1.25 GB to 1.02 GB.
- **`scripts/perf-harness.ts`, main against this:**

  | step                | main       | split      |
  | ------------------- | ---------- | ---------- |
  | `host.start`        | 4.3–4.8 s  | 1.0–1.1 s  |
  | `listSessions`      | 1.2–1.8 s  | 0.7–1.0 s  |
  | hello payload       | 650–760 ms | 550–630 ms |
  | 30 session switches | 250–360 ms | 280–330 ms |

  Switches were already cheap, and stay so.
- **`test/perf_budget_test.ts`, the sweep case.** It takes about 700 ms of CPU
  on main and fails there, and about 300 ms split.

## Why

`events` holds each event's metadata and its whole provider payload (`native`)
in one `WITHOUT ROWID` row. On 2026-12-18 the live database was 1.15 GB: 245,350
events across 437 sessions, 806 MB of it `native`, and 539 MB of that tool
results. Anything that walks a session's rows, or the whole table, drags the
bodies through SQLite's page cache, and every `json_extract` filter has to read
a whole body, overflow pages and all, to answer a question about one small
field.

The per-event cost that saturated a core on 2026-12-16 is already fixed
(statistics, index reads joined in JS, the incremental link scan: about 1.5 ms
an event now). So this is not a fire. What is left is the cost of **sweeps**:
`host.start` folding every session, cold `listSessions`, the bus's lookups
across a family, the burn view. Those still read bulk they do not need, and they
grow with the log. The measurements below put a number on that.

## 1. Every query that touches `native`

All SQL on `events` lives in `src/host/store.ts`. No other module queries the
table: the rest of `src/host` reads `EventRecord.native` from what the store
returns, so the layout is private to the store. Outside it, three places read
the table directly: `src/backup/export.ts` (dumps every table generically),
`scripts/perf-replay.ts` (`SELECT native`) and `test/store_test.ts` (a query
plan check).

"Bodies" means the query still needs `native` after the split (a join to
`event_bodies`); "metadata" means it can be answered from `events` alone.

| store method (line)                                                                            | uses `native` for                                                                                   | after the split                                |
| ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| `#migrate` model backfill (609)                                                                | `json_extract($.model)` of the newest `system.init`                                                 | bodies (one-off, old files only)               |
| `attention` words (1020)                                                                       | `wholeText(native)` of the newest assistant message                                                 | bodies, one row                                |
| `attention` waiting/mark/dismissed/lifecycle                                                   | `json_extract` of `$.action/send/approve`, `$.label/op/origin.kind`, `$.mark`, `$.to/stage/cleared` | bodies, one row each, found by kind first      |
| `attention` prompt, decided                                                                    | none                                                                                                | metadata                                       |
| `ranIn` moves (1316)                                                                           | `json_extract($.from.provider/.repoRoot)` over `helm.moved`                                         | bodies, few rows                               |
| `#appendEvent` (1380)                                                                          | writes it                                                                                           | writes both tables                             |
| delta deletion (1402)                                                                          | none                                                                                                | metadata, plus deleting the bodies it drops    |
| `lastEventOfKind` (1421, 1427)                                                                 | returns it; filters `$.type`                                                                        | bodies, one row; filter on `native_type`       |
| `lastHumanPrompt` (1440)                                                                       | returns it; filters `$.origin.kind`                                                                 | bodies (few rows)                              |
| `countEventsOfKind`, `toolsCalled`, `busDeliveries`                                            | none                                                                                                | metadata                                       |
| `event`, `eventsOfKinds`, `newestOfKinds`, `eventsAfter`, `eventsTail`/`#page`, `eventsBefore` | return records                                                                                      | bodies                                         |
| `undeliveredBus` (1535, 1542)                                                                  | `$.messageId`, `$.allow`, `$.delivery`; returns records                                             | ids: metadata (`message_id`); received: bodies |
| `#messageIds`, `busVetsOpen` (1556, 1612)                                                      | `$.messageId` only                                                                                  | **metadata** (`message_id`)                    |
| `busReceived`, `busVetted` (1582, 1595)                                                        | filter `$.messageId`; return record                                                                 | filter on `message_id`, one body               |
| `busVetAsked` (1633)                                                                           | filter `$.messageId`                                                                                | **metadata**                                   |
| `busHeardFrom` (1621)                                                                          | `$.type`, `$.from`                                                                                  | `native_type` then bodies of matching rows     |
| `busRelayReceived` (1647)                                                                      | `$.relay.of.*`                                                                                      | bodies of `helm.bus.received` rows             |
| `eventsAbout` (1706)                                                                           | returns records                                                                                     | CTE metadata; result bodies                    |
| `contextEvents` (1735)                                                                         | `instr`/`json_extract` on codex items, usage fields                                                 | bodies, narrowed by kind                       |
| `eventsContaining` (1776, 1794)                                                                | `instr(native, needle)`                                                                             | bodies (a text search must read text)          |
| `callsNaming` (1818)                                                                           | `instr(native, needle)`                                                                             | bodies                                         |
| `burnEvents` (2144, 2170)                                                                      | `json_object` of usage fields                                                                       | bodies                                         |
| template prompt (900), `recentRepoRoots`                                                       | none                                                                                                | metadata                                       |

Most reads still want bodies, because most return `EventRecord`s. The win is not
that fewer queries read bodies; it is that the walk to find rows no longer
crosses them, and the bus's id lookups stop reading them at all.

## 2. The options

### A. Full split (recommended)

```sql
CREATE TABLE event_bodies (id INTEGER PRIMARY KEY, native TEXT NOT NULL);
CREATE TABLE events (
  session_id, seq, ts, source, kind, role, text,
  tool_name, tool_use_id, parent_tool_use_id,
  native_type TEXT,   -- json_extract(native, '$.type'), filled on append
  message_id TEXT,    -- json_extract(native, '$.messageId'), filled on append
  body INTEGER NOT NULL,  -- event_bodies.id
  PRIMARY KEY (session_id, seq)) WITHOUT ROWID;
CREATE INDEX events_by_kind ON events (session_id, kind, seq);
```

Bodies go in a **rowid** table that `events.body` points into, not a second
`WITHOUT ROWID` table keyed `(session_id, seq)`. I prototyped both:

- A rowid table keeps up to about 4 KB of a row on its leaf page. A
  `WITHOUT ROWID` table spills anything over about 1 KB to overflow pages. The
  rowid file came out 948 MB against 1,128 MB, and the fold that reads bodies
  ran in about half the time.
- `b.id = e.body` is always a rowid seek. The keyed join picked a plan that
  scanned bodies (270 ms for a 200-event page) until `ANALYZE` covered the new
  table, so it would also need the seeded statistics that `events` has.

Only two fields are promoted: `$.type` and `$.messageId`. They are the ones the
bus filters on in loops. Every other `json_extract` filter (`delivery`, `allow`,
`label`, `relay.of`, `from.*`, usage) runs on rows already narrowed by
`events_by_kind` to a handful of small `helm.*` bodies. With the split those
cost one rowid seek each: the "newest mark" sweep over all 437 sessions took 5
ms. A column per field would add schema for no measurable gain. Add one later if
a query shows up in a profile.

### B. Promoted columns only (not recommended)

`ALTER TABLE events ADD COLUMN message_id` and backfill it. I measured this and
it made the bus sweep **slower**, 71–80 ms before and 121 ms after. `ADD COLUMN`
appends the column to the end of the record, after `native`, so reading
`message_id` walks the body's overflow chain. Doing B properly means rebuilding
the table with the new columns ahead of `native`. That costs as much as the full
split and leaves the bodies in the way, so B is not a cheaper step towards A.

## 3. Measurements

These ran on a read-only `.backup` of the live database, with the scratch
scripts deleted afterwards. Each query ran on a fresh connection with the same
64 MB cache `Store` uses, and with the OS cache warm. Numbers are medians.

| query                                                   | now        | split (rowid bodies) |
| ------------------------------------------------------- | ---------- | -------------------- |
| orchestrator (15,752 events, 83 MB): 200-event page     | 2.6–3.4 ms | 2.5 ms               |
| orchestrator: bus message ids (`#messageIds`)           | 5.9–6.7 ms | 0.3 ms               |
| orchestrator: `eventsAbout`-shaped fold (3,739 rows)    | ~200 ms    | 48 ms                |
| orchestrator: `eventsContaining` from seq 0             | ~340 ms    | ~150 ms              |
| all 437 sessions: bus ids                               | 71–80 ms   | 4–11 ms              |
| all sessions: a fold that reads bodies (14,619 rows)    | 600–660 ms | 200–480 ms           |
| whole table metadata scan                               | 150 ms     | 30 ms                |
| lookups by kind already fixed (attention, missing kind) | ~0 ms      | ~0 ms                |
| file size after `VACUUM`                                | 1,153 MB   | 948 MB               |

The metadata (49 MB, plus 15 MB of `events_by_kind`) now fits in the page cache
`Store` already sets. Today the cache holds only a fraction of the table.

The win is real but bounded. Sweeps get 3–20× faster, the bus's id lookups no
longer depend on how much tool output a session holds, and the file is 18%
smaller. The per-event hot path barely moves, because #62 and its follow-ups
already fixed it.

## 4. Migration

It runs **at startup, in `Store#migrate`, in one transaction**. It is detected
by `events` still having a `native` column.

1. `CREATE TABLE event_bodies`, then
   `INSERT INTO event_bodies (native) SELECT native FROM events ORDER BY session_id, seq`.
   On an empty table the rowids come out as 1..N in that order.
2. `INSERT INTO events_new …, row_number() OVER (ORDER BY session_id, seq)`,
   with `native_type` and `message_id` extracted, guarded by
   `json_valid(native) AND json_type(native) = 'object'`.
3. Drop `events`, rename `events_new`, recreate `events_by_kind`, commit.
4. Outside the transaction, `VACUUM`. If it fails (for example, not enough
   disk), log it and carry on: the free pages get reused by later appends.

**Measured on the copy:**

- Steps 1–3 took 21 s for the keyed variant and 70 s for the rowid one. The
  rowid run used 12 s of CPU and was I/O-bound on a busy disk.
- `VACUUM` then took 9–12 s.
- The file grows to 2.1 GB until the `VACUUM`. The WAL grows by about the size
  of the new tables. Expect a one-off startup of about 1–1.5 minutes, so log a
  line saying so.

Doing it online, in chunks, while helm serves would mean two layouts live in the
store at once for one minute of saved downtime. I don't think that's worth it.

**Crash safety.** It is one SQLite transaction in WAL mode. I killed the
migration with `kill -9` 6 s in, with 287 MB in the WAL. On reopen the old
layout was intact (245,350 events, no `event_bodies`). The next start retries
from scratch.

**The record does not change.** After the migration, a join of old against new
on `(session_id, seq)` found 0 rows where `native`, `text` or `kind` differed.
`native` is moved byte for byte. `native_type` and `message_id` are derived from
it once, on append, and since a body never changes they never go stale.
`EventRecord` and every store method keep their signatures. The log stays
append-only: an append writes the body row and the event row in the transaction
`#appendEvent` already holds.

**Streaming deltas.** The `DELETE` of superseded deltas becomes
`DELETE FROM events … RETURNING body`, followed by deleting those body ids, in
the same transaction. Deltas are tiny (405 rows, 129 KB live), so this costs
nothing. A rowid freed this way can be reused by the next body, which is
harmless because nothing else refers to it.

**Downgrade.** Older helm code cannot read the new file. Rolling back means
restoring the pre-migration backup export, which recreates the old schema, or
running a small reverse script. The PR should say so.

**Backup export.** `src/backup/export.ts` dumps tables generically and numbers
non-events chunks by row index. A deleted delta body would shift every later
chunk of `event_bodies`. So file `event_bodies` by `id / CHUNK`, the way events
are filed by `seq`, and the backup changes only where the log grew. A restored
old backup recreates the old schema, and `Store` migrates it on open.

## 5. PR plan

1. **Funnel event reads through one helper. No behaviour change.** Every
   `SELECT * FROM events` becomes `this.#events(where, …)`, which owns the
   column list and `eventFromRow`. `scripts/perf-replay.ts` reads through
   `Store`. That makes the next PR a change to one place.
2. **The split.** It adds:
   - the schema and the `#migrate` step above;
   - `#appendEvent` writing both tables, and the delta delete;
   - `#events` joining `event_bodies`;
   - `#messageIds`, `busVetsOpen`, `busVetAsked`, `busReceived`, `busVetted` and
     `lastEventOfKind(type)` reading the promoted columns;
   - the backup export filing `event_bodies` by id.

   Tests:
   - **Round trip:** a file in today's layout, with odd natives (a non-object,
     invalid JSON, nested `messageId`), opens and migrates, and every
     `EventRecord` deep-equals what it was. A second open is a no-op.
   - **Interrupted:** a migration made to throw after step 1 leaves the old
     layout readable, and the next open completes it.
   - **Plans:** extend the `events_by_kind` test in `test/store_test.ts` so that
     `#messageIds`, `busVetAsked` and `countEventsOfKind` do not mention
     `event_bodies` in `EXPLAIN QUERY PLAN`, and `#page` reaches it only by
     rowid.
3. **The budget that proves it**, in `test/perf_budget_test.ts`: a second case,
   "a sweep of every session reads no tool output". It builds 30 sessions of 300
   events with 8 KB tool results and some bus traffic, with `PRAGMA cache_size`
   cut to 2 MB so bodies cannot hide in the cache. Then it times
   `host.listSessions()` plus `undeliveredBus` and `busVetsOpen` over every
   session. Set the bound between the two layouts, as the first case does
   between stats and none. Check that it fails on the PR 1 tree and passes on PR
   2's. Land it with PR 2.
4. **Afterwards, optionally:** update docs/perf.md with live numbers from
   `scripts/perf-harness.ts` (`host.start`, cold `listSessions`) before and
   after, and promote another field only if a profile shows its `json_extract`.

## Open questions for the user

1. Is a one-off startup of about 1–1.5 minutes acceptable, or does the migration
   need to run online?
2. Is "restore the backup to downgrade" enough, or should PR 2 ship a reverse
   script?
