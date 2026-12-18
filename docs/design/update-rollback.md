# Self-update rollback

## Why

helm updates itself: a commit lands, the deployer checks it in a copy of its
own, offers it, and on **Update** restarts onto it (`docs/deploy-dir.md`). The
trial start catches code that cannot start on a copy of the database. It does
not catch code that starts in the trial and then fails for real. Then launchd
restarts the same bad commit every 10 seconds, forever. The page is down, so
nobody can press anything, and every session in helm stops until the user opens
a terminal and repoints `.deploy/current` by hand. A self-updating tool that can
brick itself on its own is the one failure the user cannot fix from helm. This
design closes it: if the new commit does not become healthy, go back to the last
commit that did, say so on the banner, and do not offer the bad commit again.

Status: PRs 1–3 built (see "As built"); PR 4 and the hang watchdog are not.

## 1. What happens today

- **Trial.** `Deployer.#try` (`src/deploy.ts`) runs `preflightCheckout` on
  `.deploy/<sha>`: `deno task check`, `deno task test`, then `tryStart`. That
  start runs `deno task start` on port 0 with a copy of the live db
  (`store.copyTo`) and the checkout's config, `backupRemote` removed and
  `trial: true` (`trialConfig` in `src/host/host.ts` turns off waits, keepers,
  the CPU watch and keep-awake). It waits up to `BOOT_TIMEOUT_MS` (60 s) for the
  "listening" line, fetches `/`, `/assets/app.js` and `/assets/app.css`, and
  then kills the process.
- **Restart.** `#restartIfReady` calls `restart(commit)`. In `main.ts` that is
  `setCurrent(projectDir, commit)` (an atomic rename of the `.deploy/current`
  symlink, `src/deploy-dir.ts`) followed by `stop()` and `Deno.exit(0)`.
- **launchd** (`scripts/launchd.sh`, `KeepAlive` true, `ThrottleInterval` 10)
  runs
  `/bin/sh -c 'if [ -f .deploy/current/main.ts ]; then cd
  .deploy/current; fi; exec deno task start'`.
  It restarts whatever `current` names, as often as that commit exits.
- **Refusal** is in memory only: `#refused` holds a commit that failed its
  checks, and it is lost on restart.

What the trial misses, because it is a trial:

1. **Crash on the real thing.** The trial has no keeper, no waits, no resumed
   sessions, no remote machines and no browser. It runs on a copy, so real file
   locks, the real tool socket path and the real port are untested. A crash in
   `host.start`'s resume, in a driver's first spawn or in the keeper's reattach
   shows up only in production.
2. **A migration.** `Store.#migrate` (`src/host/store.ts`) runs on the copy, so
   a migration that throws is caught. A migration that succeeds but leaves data
   the code then trips over is caught only if the trial touches that data. One
   that is slow on the real db (the copy is the same size, but cold) can pass in
   60 s and then time out.
3. **Late failure.** A crash after the first 60 s: a timer, the first bus
   message, the first backup.
4. **A hang.** The process is alive but does not serve, or serves and never
   answers a socket. launchd only restarts a process that exits.
5. **A page that fails to load.** The trial checks that the assets are non-empty
   with a 200. An `app.js` that throws in the browser passes.

Rollback helps with 1, 2 (when the old code can still read the db), 3 (within
the health window) and, in v2, 4. It cannot help with 5, because the server is
fine. 5 needs a client-side "the new page failed to boot" report. That is out of
scope here.

## 2. The mechanism

**Records**, all in `.deploy/`, which only helm writes:

- `good`: a symlink to the last commit that ran healthy, set the same way as
  `current`.
- `boots`: one line per start of a commit that is not yet good,
  `<sha> <epoch-seconds>`, appended by the boot script.
- `rolled-back`: written by the boot script when it rolls back:
  `bad=<sha> good=<sha> boots=<n> at=<s>`, followed by the last 40 lines of the
  launchd log.
- `boot.sh`: the boot script itself (see "Who decides").

**Healthy** means three things, in this order:

1. The server is listening.
2. `host.start` has resolved.
3. The process fetches its own `/`, `/assets/app.js` and `/assets/app.css`, the
   same check as `tryStart`, and they pass.

After that it must stay up for `HEALTHY_AFTER_MS` (10 min) to cover late
failures. At that point the process points `good` at itself and truncates
`boots`. Resumed sessions are deliberately not part of it: a session failing to
resume is per-provider, often the provider's fault, and already shown on that
session. If the self-fetch fails, the process exits with code 3, which counts as
a failed boot.

**Who decides.** The new process cannot decide if it crashes at import. The old
process has exited, and a blue/green handover would need two servers on one port
and one keeper. So the decision sits in launchd's command, as a small POSIX `sh`
script:

```
if [ -f .deploy/boot.sh ]; then exec /bin/sh .deploy/boot.sh "$deno" "$task"; fi
<today's line>
```

`boot.sh` does this:

1. Reads `current` and `good`, then appends `current` to `boots`.
2. If `current` ≠ `good` and `boots` has ≥ `MAX_BOOTS` (3) lines for `current`
   within the last 30 minutes, it checks the schema (§3). If the schema allows
   it, it repoints `current` at `good` and writes `rolled-back`.
3. It runs `cd .deploy/current && exec deno task start`.

`boot.sh` must not come from the commit under trial: a bad commit could break
the thing meant to save it. So when a commit becomes good, helm copies that
commit's `scripts/boot.sh` to `.deploy/boot.sh`. The script is always the
last-good one, under the same safety as the code it guards. It is plain `sh`
with no deno, so a broken deno install still boots the previous script.

The `if [ -f ]` guard covers two cases. A fresh install with no `.deploy` runs
today's line. A plist installed before this change keeps working, with no
rollback, until `scripts/launchd.sh install` is run again. As with HELM_START,
re-running the install is the user's step, never automatic, since it changes the
machine.

**No rollback loop.** A rollback only ever moves `current` to `good`, and `good`
is a commit that has run healthy, so it never walks further back. If `current` =
`good` and it crash-loops anyway, `boot.sh` does nothing. That is today's
behaviour, and the cause is not a new commit: the environment, the db, or a
provider changed. On that second failure it posts one macOS notification
(`osascript -e 'display notification'`), once per `good` commit, using a stamp
file. The loop is bounded by `MAX_BOOTS` × `ThrottleInterval`, about 30 s,
before helm is back on the good commit.

**Hang (v2).** `boot.sh` runs deno as a child instead of `exec`. If `good` is
not the current commit after `HANG_AFTER` (5 min), it kills the child and exits
non-zero, which counts as a boot. This is left out of v1: hangs at boot are
rarer than crashes, and a watchdog in `sh` is the fiddliest part.

## 3. Data

The old code must be able to run on a db that the new code has opened. Today
that holds by convention only. `#migrate` adds nullable columns and
`CREATE TABLE IF NOT EXISTS`, and old code ignores both. PR #106's proposed
migration (moving `events.native` into a body table) breaks the convention: old
code would read events with no body.

- **Schema epoch.** The store sets `PRAGMA user_version` to `SCHEMA_EPOCH`, a
  constant bumped only by a migration that old code cannot read. Additive
  columns do not bump it. On open, a store whose `SCHEMA_EPOCH` is lower than
  the file's `user_version` refuses to start and prints a clear line. This holds
  whoever starts it, including a hand-run `git checkout`.
- **Rollback stops at an epoch bump.** When a commit becomes good, helm writes
  its epoch to `.deploy/good-epoch`. After each migration, the store writes the
  file's epoch to `.deploy/db-epoch` (a file, so `sh` reads it without sqlite).
  `boot.sh` rolls back only if `db-epoch` ≤ `good-epoch`. Otherwise it notifies
  and leaves things as they are: going back would only trade one crash loop for
  another.
- **Backup before a breaking migration.** A migration that bumps the epoch first
  writes `VACUUM INTO <dataDir>/pre-epoch-<n>.db`, and keeps the last two. A
  human can restore it (losing what happened since). Rollback never restores it
  automatically, because that silently discards sessions' events. This is the
  downgrade #106 already asks about, so it is decided once, here.
- **A breaking migration is a deliberate, rare event.** Its PR says so, and the
  update banner says so too ("This update changes the database: it cannot be
  rolled back automatically") from a `migrates` flag that the trial reports by
  comparing epochs before and after. Additive migrations, the usual kind, keep
  rollback fully automatic.

## 4. Telling the user, and holding the bad commit back

At start, the restored helm reads `.deploy/rolled-back`, if it exists, and seeds
`Deployer.#refused` with these fields:

- `commit` = bad
- `problem`: "Restarted onto `abc1234`; it exited N times without becoming
  healthy, so helm went back to `def5678`", followed by the log tail
- `at`

The existing failure path then does the rest:

- The banner shows an `UpdateFailure` with **Fix it**, which hands the problem
  to the orchestrator using `failureText`'s wording, adjusted for the case.
- `helm_status` quotes the same text, since it already reads `update.problem`.
- `#note` writes the rollback to the host log.

**Held back until main moves.** `consider` already skips
`commit === #refused.commit`. Because the marker is on disk, the refusal now
survives restarts. A newer head is tried normally: it may be the fix. The marker
is deleted when a different commit becomes good. A user who wants to retry the
bad commit anyway presses **Try again**, which deletes the marker and re-runs
the preflight. Without that button, only a new commit could clear it.

## As built (PRs 1–3)

Review of the first cut changed these:

- Healthy is 10 min up, not 2, and boots count over 30 min: a commit that
  crashes a few minutes in still rolls back.
- After a rollback, nothing restarts without the user's **Update**, so a newer
  commit built on the bad one cannot crash-loop again on its own.
- A page-only update marks its commit good too (same server code), without
  taking its `boot.sh`. A `boot.sh` that fails `sh -n` is never taken.
- An already good commit whose self-check is slow logs it and stays up.
- **Try again** is not built: a newer commit clears the hold.

Known limits: `boot.sh` counts starts, not their cause, so a crash loop from
outside the code (disk full, a port taken) right after an update blames that
update. The rollback is then harmless (the good commit loops the same way and
notifies), but the update is held until main moves. A commit that crashes only
after 10 min becomes good. The schema epoch (PR 4) is not built.

## 5. PR plan

1. **Healthy marker** (small, no behaviour change). `src/deploy-dir.ts` gains
   `markGood` and `goodDeploy`. `main.ts` runs the self-fetch, then waits
   `HEALTHY_AFTER_MS` and calls `markGood`. Tests: a fake clock and fake fetch.
   Good is set only after both, never on a failed self-fetch (exit 3), and never
   on a trial start.
2. **Rollback in `boot.sh` + plist line.** `scripts/boot.sh`, which `markGood`
   copies to `.deploy/boot.sh`, and the new launchd line. Tests run `boot.sh` in
   a temp `.deploy` with a fake `deno` script that exits 1 or records its cwd.
   They check five things:
   - 3 crashes roll back to `good` and write `rolled-back`.
   - `current` = `good` never moves.
   - No `good` means no rollback.
   - Stale boots older than 30 min do not count.
   - The notification stamp fires once.
3. **Surface it.** Seed `#refused` from `rolled-back`, add the text, add **Try
   again**, clear the marker on the next good commit. Tests use the fake
   deployer (`test/deploy_test.ts`): a marker present makes the banner failure
   show and the bad commit is not offered, while a newer head is.
4. **Schema epoch.** Add `user_version`, `SCHEMA_EPOCH`, refusal to open a newer
   file, `db-epoch` and `good-epoch`, the `boot.sh` comparison, and
   `VACUUM INTO` before a bump. Tests: an older store refuses a newer file, and
   `boot.sh` will not roll back across an epoch. This should land before #106's
   migration.
5. **(v2) Hang watchdog** in `boot.sh`.

PRs 1–3 give most of the value: a commit that crashes for real comes back on its
own in about 30 s, and the user sees why. Then PR 4 makes that safe once
breaking migrations exist. The only machine step is one re-run of
`scripts/launchd.sh install`, for the user to do.

## Open questions

1. Should a breaking migration need the user's explicit **Update** even when
   updates are otherwise automatic?
