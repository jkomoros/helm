# Shared last directory for the new-session form

## Why

The new-session form opens on the directory of the last session the user
started from it. That choice lives in the browser's `localStorage`
(`src/client/last-directory.ts`, key `helm.lastDirectory`), so the phone and
the desktop each remember their own. Start a session in `~/Code/app` on the
desktop, then pick up the phone: the form opens on whatever the phone last
used, often a repository the user has not touched in days. The folder is
the field users most often have to fix by hand, and the fix is that helm, not
each browser, remembers it.

## Today

- `#start` (`src/client/app.ts`) writes `{cwd, worktree?}` to `localStorage`
  only after a start from the form succeeds. Landing a dream and making a
  template also send a `start` command but do not write it; agent spawns
  never touch it.
- The form opens on: a draft `new:cwd`, else `readLastDirectory`, else the
  open session's repository (`openingDirectory`), else `recentDirectories[0]`.
- `recentDirectories` is `folderChoices(store.recentRepoRoots(), ...)`:
  repositories ordered by their sessions' latest `updated_at`. Agent spawns
  and busy children move a repository up, so it is "where work happened
  last", not "what the user last chose". It must stay a plain list.
- `worktree` in the saved value is only a choice *against* the repository's
  default (`rememberedWorktree`). The default itself is already server-side:
  the `repo_worktree` and `repo_kind` tables, set from the form by a human
  (`#setRepoWorktree`). Nothing here changes them.
- The host cannot tell a form start from the other web starts: all three are
  `kind: "start"` with a human `issuedBy`; only the payload's shape differs
  (`makesTemplates`, a "Land:" title).

## Option 1: derive from existing records

Read the newest `commands` row of kind `start` with a human `issuedBy`, minus
those with `makesTemplates` or a `Land:` title. No new state, but it guesses
from payload shape, breaks quietly when the next web-started kind is added,
counts starts that failed (the receipt says so, but that is a second join),
and the worktree choice must be re-derived from `worktree` plus the default
at that time. Rejected: a fragile query to save one row.

## Option 2: a recorded choice (recommended)

1. `StartCommand` gains `remember?: true`, set only by the form's `#start`.
2. On a start that succeeds with it and a human `issuedBy`, the host writes
   one row in a new `last_directory` table (`id = 1`, `cwd`, `worktree`
   NULL/0/1, `set_at`, `set_by`), the same shape as `repo_worktree`. The
   client sends the remembered worktree choice it already computes.
3. `HostDescription` gains `lastDirectory?: {cwd, worktree?}`.
4. The client reads `description.lastDirectory` where it reads
   `readLastDirectory` today, falling back to `localStorage` (so a page
   against an older host, or before the first shared start, behaves as now).
   `writeLastDirectory` stays as that fallback; it can go in a later change.
   `recentDirectories` is untouched.

## When phone and desktop disagree

Last start wins, across all devices: the row is overwritten by whichever
device started a session from the form most recently. That is the point of
the change: the user's newest choice anywhere. Two things still beat it, both
local and short-lived: a form already open with a draft `new:cwd` keeps its
draft, and an explicit pick on the form. The description reaches a page only
in `hello`, on connect, so an open page would keep the old value until it
reconnects; the host also broadcasts a one-field `lastDirectory` message on
each write, and the page swaps it into its description.

Not per login: helm is one user's, and keying by `issuedBy` would split
the very phone/desktop pair this joins.

## Size and tests

Small, about 80 lines: one table and two store methods; two fields in
`types.ts`; the write, `describe()` and the broadcast in `host.ts`/`server.ts`;
in `app.ts`, send `remember`, read the description first, take the broadcast.

Tests: `store_test.ts` round-trip and overwrite; `host_test.ts` with the
fake driver: a `remember` start records it, an agent spawn or a start
without `remember` does not, a failed start does not, `describe()` carries
it; `last_directory_test.ts`: the description's value wins over storage, and
storage is used when it is absent; an alias in `directoryAliases` still maps.
