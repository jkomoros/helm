# The deploy directory

## The problem

helm ran straight from its checkout. It checked each new commit, then restarted
onto the checkout, so it could only offer the commit checked out. Sub-agents
land every few minutes, and a commit that landed during a check threw that check
away: **Update** often showed "Checking newer code" and made the user wait for a
fresh one. A crash, too, started whatever the checkout had, checked or not.

## The design

What runs is decoupled from what is checked out.

```
<checkout>/.deploy/<commit>/   one commit's files, from `git archive`
<checkout>/.deploy/current     symbolic link: the commit launchd starts
```

- **Each commit is checked in a copy of its own.** `src/deploy-dir.ts` exports
  the commit into `.deploy/<commit>` (under a scratch name, renamed when whole),
  and the preflight runs `deno task check`, `deno task test` and the trial start
  there, with the checkout's config. A commit that lands meanwhile no longer
  spoils the check: the result is for that commit, whatever the checkout has.
- **What passed stays on offer.** While newer code is checked, the page keeps
  offering the last commit that passed, and **Update** restarts onto it at once,
  cutting the newer check short. When the newer one passes, it is offered
  instead; when it fails, the older one stays on offer.
- **A restart points `current` at the commit, then exits.** launchd starts
  `current`. So a crash restarts the last commit that passed (or went live by
  the page lane), never half-done work in the checkout.
- **The page lane** checks and builds the page from the copy, serves it from the
  running process as before, and points `current` at it too.
- **Changes in the checkout no longer hold updates**: they are not in the
  copies. The page still shows them and offers "Move to a worktree".

A process running from a copy knows its checkout as the copy's grandparent
(`checkoutOf`), and its commit as the copy's name. The config, the data
directory, the guard, the commits watched, the backups and `helmDir` are all the
checkout's, as before. `dataDir` is unchanged: a relative one is still resolved
against the checkout.

## Where it lives, and why

Inside the checkout, ignored by git (`/.deploy/` in `.gitignore`):

- The guard already keeps every session out of the checkout, so it keeps them
  out of the deploy directory with no new rule. Only helm writes it.
- It is not in the data directory, which is backed up by git.
- `deno fmt` and `deno lint` from the checkout skip it, being ignored; run
  inside a copy, they find the copy's own `deno.jsonc` and check it.

## Starting it: launchd and the bootstrap

`scripts/launchd.sh install` now has launchd run

```
/bin/sh -c 'if [ -f .deploy/current/main.ts ]; then cd .deploy/current; fi; exec deno task start'
```

from the checkout, with `HELM_START=deploy`. Before any commit has passed (a
fresh install), it starts the checkout, as before. `HELM_START=deploy` tells
helm that a restart starts `current`, so it may offer a commit other than the
checkout's.

An agent installed before this starts the checkout and has no `HELM_START`. helm
then behaves as it did: it only offers the checkout's own commit, a commit that
lands mid-check throws the check away, and changes in the checkout hold the
update. The checks still run in a copy. Re-running `scripts/launchd.sh install`
from the checkout moves it over; it is not done automatically, since it changes
the machine.

## Pruning

Each new copy prunes the rest down to the four newest, never removing the one
`current` names or one a running process uses. Leftovers of an interrupted copy
go after an hour.

## Going back to the last good commit

The trial start cannot catch code that starts on a copy and then fails for real.
So a commit started from `current` checks its own page once it is up and, ten
minutes later, points `.deploy/good` at itself and copies its own
`scripts/boot.sh` to `.deploy/boot.sh`. launchd runs that script, when there is
one. It counts the starts of `current`, and after three in half an hour that did
not become good, it points `current` back at `good` and writes
`.deploy/rolled-back`. The restored helm shows that as a failed update, with Fix
it, and does not offer the bad commit again until the checkout moves past it.
`boot.sh` never goes further back than `good`: if that keeps exiting too, it
posts one notification and leaves it to launchd. An install made before this has
no `boot.sh` in its command; re-running `scripts/launchd.sh install` adds it.
See docs/design/update-rollback.md.
