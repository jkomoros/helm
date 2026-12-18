# Claims in their own SQLite file

Status: design, for review. Nothing here is built. The idea came from a Gemini
review, via the Dreams item "Claims in their own SQLite file".

## Why

The idea is to keep the claims tables' writes and backups off the event log's
database. **The measured case is weak, and I recommend not doing it now.** The
numbers below come from a read-only `.backup` of the live `helm.db`, taken on
2026-12-18. The copy has since been deleted.

- **Size.** All 15 `claim_*` tables and their indexes come to 744 KB of a
  1,166 MB file, 0.07%. `events` is 1,142 MB. The largest claims table is
  `claim_steers`: 796 rows, 508 KB.
- **Write rate.** On 2026-12-17 there were 308 steers queued, about 25 claims
  runs and about 85 history rows, which makes a few hundred to a thousand small
  writes once state updates are counted. The same day logged 113,247 events.
  Claims writes are under 1% of the write transactions.
- **Contention.** There is none to remove. `ClaimsStore` uses the `Store`'s own
  `DatabaseSync` (`host.ts`, `options.store.database`). That connection is
  synchronous and runs on one JS thread, so a claims write and an event append
  never wait on each other's lock. A second file opened by the same process
  would not add any concurrency.
- **WAL and checkpoints.** The WAL was 16 MB when I copied the db, almost all
  of it event pages. Claims writes add a few pages to each checkpoint.
- **`PRAGMA optimize` and the seeded statistics.** These matter only for
  `events_by_kind`. The claims tables are too small to be analysed or to need
  statistics.
- **Backups.** This is the one place the cost is real, but it is the events'
  cost, not the claims'. `exportDatabase` on the copy took 12–13 s and read
  every row, even on a second run where nothing had changed. That produced 896
  MB of text. The claims alone, exported from a file of their own, took 32 ms
  and came to 684 KB. The claims already get their own files under
  `db/claim_*/`, so a claims change touches only those files in the backup
  commit. A separate file would only help if we wanted to back claims up **more
  often** than the full export runs, and nobody has asked for that.
- **Joins.** No query joins claims with events or sessions. All claims SQL is in
  `src/host/claims/store.ts`, and nothing outside `src/host/claims/` names a
  `claim_*` table. So the split itself is cheap. That is a reason it would be
  easy, not a reason to do it.

There are two arguments that are not about performance, and both are small:

1. **Blast radius of an event-log restore.** #111 adds `pre-epoch-<n>.db`
   copies, and #106 adds a breaking migration. If either restore path is
   used, it also rolls back claims decisions the user made after the copy was
   taken. Those decisions are curated by hand, so losing them hurts more than
   losing log rows. But restores are rare and manual, and the backup export
   still holds the claims.
2. **The `ClaimLedger` seam.** `claims/store.ts` already expects that a shared
   claims engine may own this store one day. A file of its own would make that
   move a copy of one file. When that move happens, though, it will be decided
   by what the shared engine needs, not by this split.

**Recommendation.** Don't build it. Revisit if one of these happens:

- claims writes become frequent enough to show up in a profile;
- we want claims backed up on a faster schedule than the full export;
- #111's automatic restore of a `pre-epoch` copy ever runs for real;
- the `ClaimLedger` moves to a shared engine.

If we build it anyway, the smallest version is below.

## Design (if built)

**The file.** `data/claims.db` gets its own `DatabaseSync`, opened in WAL mode
with `synchronous = NORMAL`. It is a separate connection, not an `ATTACH`. A
transaction that spans two files in WAL mode is not atomic across them, and no
claims transaction needs to touch the event tables. `Store` stays as it is.
`host.ts` opens the claims file next to it and passes it in:
`new ClaimsStore(openClaimsDb(dataDir))`. `ClaimsStore` already takes a
`DatabaseSync`, so its SQL and every test that builds it on `:memory:` stay the
same. `scripts/claims-import.ts`, which today opens `helm.db` itself, opens
`claims.db` instead.

**Joins.** None exist, so nothing needs replacing. Claims point at events only
by value: `session_id`, `message_ref`, and `(session_id, seq)` on steers. They
copy the text they need, so a dangling reference after a restore is harmless.

**Migration, at startup, before the engine starts.** This lives in
`openClaimsDb`. It is idempotent, so a crash part way through is simply
retried on the next start:

1. If `helm.db` has no `claims` table, there is nothing to do.
2. If `claim_meta` in `claims.db` lacks `moved_from_helm_db`, run one
   transaction on `claims.db`: create the schema, then `ATTACH` `helm.db`
   read-only and `INSERT … SELECT *` from each `claim_*` table. Explicit ids
   carry `AUTOINCREMENT` forward, because SQLite raises `sqlite_sequence` to the
   largest id inserted. Set the marker and commit.
3. In one transaction on `helm.db`, drop the `claim_*` tables. If the old code
   was run after the move and wrote rows into those tables, they are lost. That
   is acceptable: see "Rollback" under #111 below.

Moving 0.7 MB takes milliseconds. The pages freed in `helm.db` get reused by
later appends, so no `VACUUM` is needed.

**Backup and export.** `backUp` calls `exportDatabase` twice: `helm.db` into
`db/` and `claims.db` into `claims-db/`. `scripts/restore.ts` restores both.
`IGNORES` gains `/claims*.db*`. The first backup after the move deletes
`db/claim_*/` and adds `claims-db/`, which is a one-off churn of 0.7 MB.
Restoring an **old** backup gives a `helm.db` that still holds the claim
tables, and the startup migration moves them. Cadence is unchanged. A faster
claims-only cadence would be a later PR, and it is the only thing that would
justify this one.

**#106 (event bodies split).** The two are independent. #106 rewrites only
`events`, inside `Store#migrate`. This migration only reads and drops the
`claim_*` tables. Either can land first. #106's `VACUUM` gets 0.7 MB smaller.

**#111 (rollback, schema epoch).** This is the one real interaction:

- **Rollback.** Moving the tables out breaks old code silently. Old code would
  create empty `claim_*` tables in `helm.db`, show no claims and tell agents
  nothing. So under #111 this is a breaking migration: it bumps
  `SCHEMA_EPOCH`, and its PR and the update banner say that it cannot be rolled
  back automatically. If this lands before #111, the PR must say that a manual
  rollback loses claims until the next roll forward.
- **Pre-epoch copies and trial starts.** `claims.db` has its own
  `user_version`, starting at 1. The `pre-epoch` copy and the trial start's
  `store.copyTo` both have to copy `claims.db` as well as `helm.db`, or the
  trial runs with no claims. That is one more file in `copyTo`.

## PR plan

There is one PR, about 150 lines plus tests.

1. Add `openClaimsDb(dataDir)` (open the file, set its pragmas, run the
   migration above) and wire it into `host.ts` and `claims-import.ts`. Add the
   second export and restore, the ignore line, and `copyTo` if #111 has landed.
   Tests:
   - **Migration.** Start with a `helm.db` that holds claims, sources and
     steers. After the migration they are all in `claims.db`, gone from
     `helm.db`, and a new source gets the next id.
   - **Crash between steps.** Leave the marker set with the tables still in
     `helm.db`. Reopening drops them and copies nothing twice.
   - **Fresh install.** No migration runs and an empty `claims.db` is created.
   - **Backup round trip.** Export both files, restore both, and the rows are
     equal.
   - **Old backup.** Restore an export that has `db/claim_*`. On open the
     claims end up in `claims.db`.
   - **`no_personal_test`.** Unchanged.
