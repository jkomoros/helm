# Folding derived state on append

Status: design, for review. Nothing here is built. docs/perf.md, "Still worth
doing" #2.

## Why

Every `session` notification and every `listSessions()` runs `#report`, and
`#report` asks the log the same questions again: what the session asks of the
user (`attention`), what the bus holds for the user's yes (`busVetsOpen`, then
`undeliveredBus`), whether its family burns (`burnFlag`). The bus asks
`undeliveredBus` again on every status change (`#flushLater`). The answers
change only when an event of a handful of kinds is appended, and every append
goes through one method. So the answers can be kept up to date as events land
and read for free, the way `#activity`, `#contextUse` and `#overview` already
are.

Since #62 none of this saturates a core. What is left is a cost that grows with
the log and is paid on the hottest path. Measured on 2026-12-18, on a read-only
copy of the live database (441 sessions, 60 live, 1.16 GB), with the scratch
script and copy deleted afterwards (medians of 7, warm cache):

| what                                                      | now       |
| --------------------------------------------------------- | --------- |
| `host.listSessions()`, cold (builds the existing folds)   | 1,035 ms  |
| `host.listSessions()`, warm                               | 84 ms     |
| of which `store.attention` × 441                          | 51 ms     |
| of which `store.busVetsOpen` × 441                        | 42 ms     |
| `store.undeliveredBus` × 441 (the bus's flushes)          | 100 ms    |
| `burnFlag`'s four `lastEventOfKind` × roots               | 5 ms      |
| side tables (`clearedSubagents`, `sessionMachines`) × 441 | 2 ms each |
| biggest session (107,898 events): `undeliveredBus`        | 17 ms     |
| biggest session: `busVetsOpen`                            | 4.5 ms    |
| biggest session: `attention`                              | 0.2 ms    |

So one `session` notification of the orchestrator costs about 5 ms of queries,
22 ms when a message waits on the user's yes, and each of its turn ends adds
another 17 ms for the flush. After this design all of these are map reads.

## 1. Inventory: every log query on the report path

Found by reading `#report` (host.ts) and following each call;
`grep -n
"store\.\(attention\|busVetsOpen\|undeliveredBus\|lastEventOfKind\)"`
finds the other callers.

| query (where)                                                                                          | reads                                                                                                                                                                                                                                                 | fold state                                                                                                      | updated by                                                           |
| ------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `store.attention` (store.ts:1013; host `#attentionOf`, `#proposalDecided`, `#planned`, 4 more; bus ×3) | `seen_seq`/`done_seq`; newest top-level provider `assistant` with text (whole text); newest `helm.prompt`, `helm.waiting-on-user`, `helm.mark` (pitch/plan), `helm.decided`, `helm.lifecycle.changed`; the newest `helm.mark.dismissed` for that mark | `AttentionState` as the query returns it, plus `dismissed: Map<markSeq, boolean>`                               | those 7 kinds; `setSeen` for seen/done                               |
| `store.busVetsOpen` (store.ts:1606; host `#busVets`, `#markMoved`, 2 more)                             | `messageId` of every `helm.bus.vet`, `helm.bus.vetted`, `helm.bus.delivered`                                                                                                                                                                          | `vets: Set<id>` less `answered: Set<id>`; count                                                                 | `helm.bus.vet`, `.vetted`, `.delivered`                              |
| `store.undeliveredBus` (store.ts:1528; host `#busVets`, 1 more; bus ×9 incl. `#flushLater`)            | every `helm.bus.received` with `delivery` in (prompt, logged); ids of `.delivered`, and of `.vetted` where `NOT allow`                                                                                                                                | `pending: Map<id, EventRecord>` in seq order; `settled: Set<id>` so a late `received` of a settled id stays out | `helm.bus.received`, `.delivered`, `.vetted`                         |
| `bus.burnFlag` (bus.ts:5154; host `#burnOf`, `#burnOfHead`)                                            | newest `helm.bus.parked`, `.refilled`, `.burn`, `.burn.ok` of a root                                                                                                                                                                                  | newest record of each of the 4 kinds                                                                            | those 4 kinds                                                        |
| `waits.view` / `waitsOnUser` (waits.ts:671, 605)                                                       | `helm.wait-check` since the open wait's seq (`eventsOfKinds`), on every report of a parked session                                                                                                                                                    | the open wait's checks, in `Waits`' own `#open` entry                                                           | `helm.wait-check` (Waits already folds open/ended waits in memory)   |
| `#kindOf` (host.ts:2748)                                                                               | `loggedKind`, once                                                                                                                                                                                                                                    | already memoised in `#loggedKinds`, set by `setKind`                                                            | nothing new: fold it formally, no I/O today                          |
| `#activityOf`, `#contextOf`, `#overviewOf` (host.ts:3157, 3168, 3699)                                  | `eventsAbout`, `contextEvents`, `#allOfKinds`, once                                                                                                                                                                                                   | already folds                                                                                                   | already applied in `#append`; `#appendAll` appends no kind they read |
| `clearedSubagents`, `sessionMachines`, `sessionBrowser`                                                | side tables, not the log                                                                                                                                                                                                                              | none: point reads on tiny tables, 2 ms for all 441                                                              | out of scope                                                         |

Not on the path: `#phaseOf` reads the overview fold and `#landing` (memory);
`#parentIdle` and `#proposalHeld` read sessions rows. `burn()` (the spend view)
is a 24-hour window sweep cached for two minutes: not a fold, and out of scope.

**Nothing here spans sessions in the log.** Each bus query reads only its own
session's log: the receiving end of a message logs `received`, `vet`, `vetted`
and `delivered` itself, and burn lives in the root's log. What spans sessions is
the _combination_ (`#planned` reads the proposer's attention, `#proposalHeld`
reads the children's vets, burn shows on the root's row). Those stay as reads
over per-session folds, which are map lookups. So there is no cross-session fold
state to keep consistent, and no ordering problem between two logs.

## 2. One shape for every fold

```ts
// src/host/folds.ts
interface Fold<T> {
  /** The kinds it reads; nothing else is given to it. */
  readonly kinds: ReadonlySet<string>;
  /** Folds one appended record in; true if `view()` changed. */
  apply(record: EventRecord): boolean;
  view(): T;
}
interface FoldDef<T> {
  name: string;
  kinds: ReadonlySet<string>;
  /** Builds it from the log: today's query, kept as the oracle. */
  fromLog(log: LogReader, sessionId: string): Fold<T>;
}
class Folds {
  constructor(log: LogReader, defs: FoldDef<unknown>[]);
  of<T>(def: FoldDef<T>, sessionId: string): T; // builds lazily
  apply(record: EventRecord): Set<string>; // names that changed
  drop(sessionId: string): void;
}
```

- **Fed by the store, after commit.** `Store#appendEvent` and `appendEvents` are
  the only writers of `events`, and the host's `#append` and `#appendAll` the
  only callers. The store calls `folds.apply(record)` once the transaction has
  committed, so a rolled-back append never reaches a fold, and no future caller
  can forget. `setSeen` updates the attention fold's seen/done the same way. The
  host makes `Folds` and gives it to the `Store`; `appendEvent` and
  `appendEvents` return the change set with the records, and the host keeps its
  order: the `event` push first, then any `session` push.
- **Behind today's signatures.** `store.attention`, `busVetsOpen` and
  `undeliveredBus` keep their names and types and read the fold. The SQL moves,
  unchanged, to `attentionFromLog` and friends, used to build a fold and to
  check it. So host.ts and bus.ts (about 25 call sites) do not change in the
  first PRs, and `burnFlag` reads `store.newestOf(root, kind)` from the burn
  fold.
- **Only a fold already built is kept up**, as today: a fold is built on first
  read from one pass of the old queries. Most of the 441 sessions are archived
  and never read again, and their folds are never made.
- **Deltas never reach a fold.** `Folds` refuses a def whose `kinds` include
  `assistant.delta`, so the delta `DELETE` in `#appendEvent` can't leave a fold
  pointing at a row that is gone.
- **Change tells the host what to push.** `apply` returns the names that
  changed. Later, the host's `aboutActivity`/`aboutContext` checks and
  `#markMoved`'s kind list become "did `attention` or `activity` change", one
  rule in place of three.

**Correctness, three ways:**

1. **Check mode.** With `HELM_CHECK_FOLDS=1`, every read of a fold also runs
   `fromLog` and throws if the two are not deep-equal. The test helper that
   makes stores turns it on, so the whole existing suite (thousands of appends
   through real host flows) checks every fold on every read. Off in production:
   it is the cost we are removing.
2. **A property test** (`test/folds_test.ts`): random sequences of the folded
   kinds plus noise (duplicate ids, `received` after its `delivered`, `allow`
   missing, null or false, a non-object `native`, sub-agent assistant text,
   empty text, deltas and their deletion), asserting fold == `fromLog` after
   every append. Seeded, 200 runs. The odd cases are where a hand fold drifts
   from SQL: `NOT json_extract(native, '$.allow')` treats a missing `allow` as
   _not_ declined.
3. **A replay of real logs**, `scripts/fold-check.ts <dataDir>`, on a read-only
   copy only: for every session, append its events of the folded kinds one by
   one into a fresh fold, and compare with `fromLog` at the end and at 20
   sampled seqs (`fromLog` reads `seq <= n` for this). Run once per fold PR; not
   in CI, as it needs real data.

## 3. Startup, and how it sits with the other perf work

**Startup does not get slower.** Folds are lazy, as today. The first
`listSessions()` builds attention and bus folds for every session it reports, at
the cost of one warm `listSessions()` today (~100 ms), once; after that a
listing costs what `store.listSessions()` and the side tables cost (~6 ms, by
the table above). The cold 1,035 ms is the existing folds (activity, context,
overview) being built for all 441 sessions, archived ones included; perf.md #4
(fold less at startup) is where that goes: build for live sessions, and for an
archived one only when its row is opened. That change is one line in `Folds`
once those folds live there.

**With the event-bodies split (PR #106).** Independent and complementary. #106
makes the _build_ of a fold cheaper (`#messageIds` and `busVetsOpen` read the
promoted `message_id` column, 6 ms → 0.3 ms on the orchestrator) and the sweeps
faster; this design takes the steady state off the log altogether, so it no
longer cares about layout. Either can land first. `fromLog` stays the one place
each query lives, so #106's PR 2 changes it there and the check mode proves the
fold still agrees.

**With perf.md #5 (split host.ts).** `src/host/folds.ts` is that seam's first
piece: the "derived-state folds as one layer with a single `apply(record)`
entry". Attention, bus and burn start there; activity, context and overview move
into it after (step 5), and `#activity`, `#contextUse`, `#overview` and
`#loggedKinds` leave host.ts. A perf problem in a fold then shows as that fold's
`apply` or `fromLog` in a profile.

**Memory.** Per built session: a few hundred bytes, the newest assistant
message's whole text (as `attention` reads it today), and the records of
messages still pending. Well under a megabyte for the whole database.

## 4. PR plan

1. **`Folds` and the attention fold.** `src/host/folds.ts` (registry, check
   mode), `attentionFromLog` (today's SQL, moved), the attention fold, the store
   feeding `apply` after commit and from `setSeen`. `store.attention` reads the
   fold. _Proves it:_ check mode on across `deno task test`; the property test
   for attention; `scripts/fold-check.ts` on a copy, attention clean for all
   sessions.
2. **Bus folds: vets and undelivered.** `busVetsOpen` and `undeliveredBus` read
   folds. _Proves it:_ the property test for the bus kinds (the `allow` and
   late-`received` cases above); a `test/perf_budget_test.ts` case, "a report
   reads no log": a session with 5,000 bus messages, `PRAGMA cache_size` cut to
   2 MB, 200 `listSessions()` + flushes under a bound set between before and
   after (check it fails on step 1's tree).
3. **Burn fold.** `burnFlag` reads the newest of its four kinds from a fold.
   _Proves it:_ property test; existing burn tests under check mode.
4. **Wait checks.** `Waits` keeps the open wait's `helm.wait-check`s in its
   `#open` entry, appended as `apply` sees them, instead of `eventsOfKinds` in
   `view` and `#judged`. _Proves it:_ existing waits tests under check mode,
   which compares with the `eventsOfKinds` read.
5. **Move activity, context and overview into `Folds`**, kind memo too. This
   step is the first PR of docs/design/split-host.md's sequence, a pure move
   onto the store hook above, after steps 1–4. No behaviour change: what
   `#appendAll` appends (`helm.bus.*`, `helm.prompt`, `helm.decided`) is no kind
   those folds read, so feeding it to them is a no-op. _Proves it:_ the suite
   under check mode. Afterwards, the host can push a session row when `apply`
   reports `activity`, `context` or `attention` changed, replacing the kind
   checks in `#append` and `#markMoved`. Then perf.md #4 (build only for live
   sessions) is a follow-up of its own.
6. **Measure and record.** `scripts/perf-harness.ts` on a copy before and after;
   update docs/perf.md.

Each step leaves the old query as the oracle, so any of them can be reverted on
its own by pointing the store method back at `*FromLog`.

## Open questions for the user

1. Is check mode on in every test run acceptable? It roughly doubles the cost of
   reads of these folds in tests; the suite is the best fuzzer we have.
2. Should step 5 (moving the existing folds) wait for perf.md #5's wider split,
   or go first as the seam it starts?
