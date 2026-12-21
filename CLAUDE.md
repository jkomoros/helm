# helm

Read `README.md` first: why helm exists, the architecture, and the Permissions
debt section.

## Rules that do not bend

- helm drives the vendor's own unmodified binary through its official
  programmatic interface, on the login already on the machine. Never read, copy
  or transmit credential or token files, never call a vendor API directly, never
  use an API key.
- The one thing helm reads or writes inside a profile directory is a session's
  transcript, copied to another Claude profile when the session is moved there,
  or to another project folder in the same profile when the session is moved to
  another directory (`carrySession` in `src/host/claude-driver.ts`). Nothing
  else in a profile is touched, and the profile and project folder copied from
  are never changed.
- helm's browser is a Chrome helm starts on a profile directory of its own
  (`docs/browser.md`). helm never opens a file in that directory, and never
  starts Chrome on the user's own profile. It speaks to Chrome over the
  debugging pipe only: never a debugging port.
- The server binds 127.0.0.1 only. Every HTTP request and WebSocket upgrade goes
  through `authorize()` in `src/web/auth.ts`, and a local WebSocket must present
  the local key.
- `bypassPermissions` stays behind the `allowBypassPermissions` config flag.
- The web half reaches sessions through `HostApi` only. Nothing under `src/web`
  or `src/client` imports the store or a driver.
- The event log is append-only. A provider event is stored verbatim. Streaming
  deltas alone are deleted, when the complete message replaces them.

## Working here

- No session works in helm's live checkout (the directory the running helm
  serves, and whose deploy directory, `.deploy`, launchd starts after a crash).
  Every change goes through a linked worktree, and lands through a pull request
  on GitHub, squash-merged: never by a commit, merge or push to main. main moves
  in the checkout only from origin, by a fast-forward. From the worktree
  (`<helm>` is the checkout):
  1. Claim the work as you start, so a helm on another machine does not do it
     too: `git commit --allow-empty -m "WIP: <feature>"`, push the branch (as in
     step 3), and `gh pr create --draft --base main`, titled with the feature,
     its body saying in your own words what is wanted, and which helm works on
     it (its name or mark, if it has one; never the machine's name). This is the
     PR that lands: open no other.
  2. Commit, `git fetch origin && git rebase origin/main`, and run the checks.
  3. `git push --force-with-lease -u origin <branch>`.
  4. Edit the PR's body: what the user asked for, what changed and why, how it
     was checked, and screenshots described or attached. Then `gh pr ready`.
  5. `gh pr merge --squash` (no `--delete-branch`: gh would try to switch the
     worktree to main; GitHub deletes the merged branch itself). If main moved
     and the merge is refused, rebase, re-run the checks, force-push, retry.
  6. `git -C <helm> fetch origin && git -C <helm> merge --ff-only origin/main`
     (or `git -C <helm> pull --ff-only origin main`).
  7. Leave the worktree: when the user archives the session, helm removes it and
     its branch if it is clean and its commits are pushed or their pull request
     merged (`src/host/reap.ts`). If the session is spoken to again, helm makes
     the worktree again (README, "A directory that is gone").

  The owner pre-authorizes landing your own helm PR by these steps: merge it and
  fast-forward the checkout yourself, with no Approve card, and do not stop to
  ask. `.claude/settings.json` allows exactly these commands.

  If `git -C <helm> log origin/main..main` shows commits origin lacks, rebase
  onto `<helm>`'s main instead of origin/main, so the PR carries them, and merge
  with `gh pr merge --merge`: a squash would leave the checkout's main diverged
  from origin.
- The repository is public. Anyone can read a branch, a commit message, a PR, a
  comment or a screenshot the moment it is pushed or posted, and deleting it
  later may not take it back. So give each a quick look first: say what was
  asked in your own words rather than quoting the owner, and leave out other
  projects, people, machines, accounts, home paths and what sessions say. Take
  screenshots on the fake driver, never of the live helm. A security hole goes
  to the owner, not into a public issue. This is ordinary care, not a reason to
  stop and ask.
- helm's tracked code, tests and docs stay generic: the owner's own projects,
  repositories, people, accounts and machines live only in local config
  (`helm.config.json`, the data directory). A personal integration is a generic
  mechanism in code (like `selfPark.refReaders` or `redCi.tracker`) with the
  personal part in config. Tests and docs use placeholders (`acme/app`,
  `~/Code/app`, alice). `test/no_personal_test.ts` checks against an untracked
  `.personal-strings`. `LICENSE` alone names the owner, as the copyright holder.
- `deno task check` and `deno task test` must pass before a commit.
- A live session spends real subscription quota. Test against
  `test/fake-driver.ts` first; keep live prompts tiny and few.
- No build step and no framework: Lit elements, light DOM, manual
  `requestUpdate()`.
- Do not run `scripts/launchd.sh` or `scripts/tailscale-serve.sh` unasked: they
  change the machine, not the repo.
