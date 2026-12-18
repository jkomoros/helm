# Quiet mode

The user sometimes gives a demo to people who matter, and sometimes works on
battery. During a demo, nothing should pop up, chime or reload. No heavy test or
build should start. On battery, helm should not drain it. Quiet mode is the one
place to say so: "quiet until 3:30".

## The state

There is one global state, `{until, since, setBy}`, kept in one row (`quiet`
table, `src/host/quiet.ts`) so that it survives a restart. Every page hears
about it in `hello` and through a `quiet` push. Only the user sets or ends it,
with the `set-quiet` command. A session's `session:` issuer is refused.

- The header's ⋯ has "Quiet for a demo…". Its sheet offers 30 minutes, 1 hour, 2
  hours, or a time. It also shows how many turns are working, with a box to stop
  them, and how many background commands keep running. Nothing stops unless the
  user ticks the box.
- While quiet holds, a banner reads "Quiet until 3:30" with **+15m**, **+1h**
  and **End**.
- At `until`, the banner asks "Demo over?". Quiet then ends by itself after
  `quiet.graceMinutes` (15), so a demo that runs long is not met by everything
  that waited.

## Its end is hard to miss

When quiet ends, everything it held goes on at once. So the banner
(`src/client/quiet-banner.ts`) grows louder as the next edge nears (`until`,
then the end of the grace):

- 10 minutes: the accent colour, "Quiet ends in 10 min";
- 5 minutes, and all of "Demo over?": larger, with a live countdown, and shown
  over the session as well as in the sidebar;
- the last minute: pulsing.

It says what waits to go on, from the sessions the page knows: "6 sessions and 3
builds are waiting" (a build is a session parked on quiet's own end). Its
buttons are **+15m**, **+1h** and **End now**.

Two system notifications are the only exceptions to quiet's silence: five
minutes before `until`, and at `until` ("Demo over?"), each with **Snooze 15m**,
**Snooze 1h** and **End quiet**. The Mac app (`apps/macos`) schedules them with
the system's notification centre when the page tells it the moments; a tap goes
back to the page, which sends the user's `set-quiet` (opening a window first if
none is open). The app withdraws them when it quits. Outside the Mac app, an
open page posts them with the browser's `Notification`, if the user allowed it
when starting or moving quiet; a click brings helm forward, where the banner has
the same buttons.

## What a demo holds

Quiet adds no pause of its own. It is one predicate, read where each thing
already starts:

| What                                                                    | Where                                         | While quiet                                         |
| ----------------------------------------------------------------------- | --------------------------------------------- | --------------------------------------------------- |
| Chimes, the tab's count, the update banner, a page reload onto new code | `src/client`                                  | silenced; the reload happens when the demo ends     |
| Auto-update (tests, trial start, restart)                               | `Deployer.held`                               | not looked for; looked for again when quiet changes |
| Backups                                                                 | `scheduleBackups(held)`                       | retried each minute                                 |
| Red CI polling and its fixer                                            | `RedCiWatch.held`                             | not ticked                                          |
| Lifecycle checks                                                        | `lookAtWatched`                               | not looked at                                       |
| Waits: `pr`, `landed`, `ci-green` and command polling, deadlines        | `WaitPort.quiet`                              | not polled, no deadline fires                       |
| Waits' wakes                                                            | `WaitPort.throttled`                          | held, given after                                   |
| Bus messages, a child's brief, peers' messages                          | bus `#held` reason `quiet`                    | held, given by `flushAll` at the end                |
| Claims runs, template suggestions                                       | `ClaimsEngine.held`, `#maybeLookForTemplates` | not armed; re-armed at the end                      |
| An agent's heavy commands                                               | Claude PreToolUse `commandCheck`              | denied, with "park_until the end"                   |
| An agent's commands that change systems elsewhere                       | `commandCheck`; Codex/Antigravity approvals   | denied, with "park_until the end"                   |
| `run_on_machine` (a command on another Mac)                             | `machineTools`' `deferred`                    | refused, with "park_until the end"                  |
| Builds and test runs already running                                    | `QuietHold` (`quiet-hold.ts`), each `ps`      | suspended, continued at the end                     |
| Spawning or proposing a session                                         | bus `#held` reason `quiet`                    | the child's brief is held, given at the end         |

A family the user types a message to during the demo is exempt (`#quietRoots`):
what they asked for runs as usual, heavy commands and changes elsewhere
included. The exemption ends with the demo. Only a typed message exempts:
answering a question, approving with a note, sending from a panel or closing one
clears what waits on the user, and asks for no work.

## Heavy commands

`heavyCommand` reads each simple command of a shell line, past `env`, `time`,
`nice` and other wrappers, and past `bash -c`. It flags:

- every test or task runner: `deno task`/`test`, `npm`/`pnpm`/`yarn`/`bun` run,
  test or install, `cargo`, `go`, `swift`, `gradle`, `mvn`;
- builds and containers: `make`, `xcodebuild`, `docker`, `npx`;
- what opens windows or makes sound: `open`, `osascript`, `say`, `xcrun simctl`,
  `gh browse`.

- a script run by its path or an interpreter whose name says it builds, tests or
  packages (`./scripts/test.sh`, `apple/scripts/build-app.sh`,
  `python3 tools/build.py`), as well as any script a shell runs (`bash x.sh`).

A task named `check`, `lint`, `fmt` and the like is light. `quiet.heavy` and
`quiet.light` in the config add prefixes, for example `"npm run build"`; the
light list wins.

The deferral is logged in the session's transcript (`helm.quiet`). The agent is
told to do what it can without the command, call `park_until` with
`{"kind": "helm", "action": "quiet-ended"}`, and end its turn. That wait is met
when the demo is over, by End or by running out (at once if none is on), asks
nothing of the user, and its wake goes out as the demo ends.

## Builds already running

The command check reads a command before it runs, and cannot see what a script
starts or what a turn began before the demo. So while a demo holds, each sample
of the load watch (`load.ts`, one `ps`) looks under every held session's agent
process for a build or test run: `xcodebuild`, `swift-frontend`, `clang`,
`cargo`, `rustc`, `make`, `gradle`, `pytest`, `jest`, `deno test`, `go test` and
the like (`heavyProcess`). The topmost such process and everything under it are
suspended with SIGSTOP, top-down. The agent process, its shell and the script
that started the build are never signalled, nor anything outside a session's
tree.

They are continued with SIGCONT, bottom-up, when the demo ends, when the user
writes to the family, or when the build leaves its session's tree (its agent was
stopped). The held pids are kept in the `quiet_held` table, so a helm that stops
or crashes mid-demo continues them as it starts; one the demo still holds is
suspended again at the next sample. A low battery suspends nothing.

The session's row shows "⏸ held for quiet: xcodebuild", its transcript a
`helm.quiet` line, and the banner counts the builds held. The agent's command
simply waits; one with a timeout may time out.

## Changes elsewhere

During a demo nothing may change the systems being shown, whatever an agent's
own instructions say. `elsewhereCommand` reads a shell line the same way and
flags what changes a system other than this checkout:

- remote shells and copies: `ssh`, `scp`, `sftp`, `mosh`, `rsync` to or from a
  `host:`;
- deploys: `gcloud`, `az`, `aws` and `doctl` with a changing verb anywhere
  (`deploy`, `ssh`, `scp`, `create`, `delete`, `update`, `restart`, `sync`,
  `update-…` and the like), `kubectl apply|rollout|delete|…`,
  `helm upgrade|install|…`, `terraform`/`tofu apply|destroy`, `pulumi up`,
  `fly deploy`, `vercel`, `firebase|netlify|wrangler deploy`, `railway up`,
  `ansible-playbook`, `gh workflow run`, `gh release create|upload|edit|delete`,
  `npm|cargo publish`;
- installs and upgrades of software, here or on the Mac being shown:
  `brew install|upgrade|…`, `mas`, `softwareupdate`, `installer`,
  `launchctl load|kickstart|…`.

`sudo` is read past like the other wrappers. `quiet.light` lets one through (for
example `"ssh build-box"`); `quiet.heavy` is for heavy commands only. A low
battery does not touch this class: it is not about power.

`run_on_machine` is deferred whatever its command: it changes another Mac.

Codex and Antigravity have no per-command hook, but they ask helm before a shell
command their sandbox does not allow. During a demo such a request for a heavy
command or a change elsewhere is refused with the same text, before any "Always
allow" rule could let it.

## Low battery

On battery below `quiet.lowBattery` percent (30; 0 turns it off), read from
`pmset -g batt` once a minute, quiet holds only updates, lifecycle checks and
backups. Heavy commands still run. Claude's agents get a note with the call
asking them to defer it or run it under `taskpolicy -b`. The banner says "Low
battery". A Mac without a battery is read once.

## Known gaps

- Codex and Antigravity have no per-command hook. What would start their turns
  (bus messages, wakes) is held like any other, and a command they ask about is
  refused (above). But a turn already running when the demo began can still run
  a command their sandbox or mode lets through without asking. A design to close
  this: [quiet-other-providers.md](design/quiet-other-providers.md).
- Work already running continues unless the user ticks the box to stop it, but
  for builds and test runs, which are suspended. A dev server or a long-running
  script that is neither still runs.
- Later: a local endpoint for Shortcuts or a Focus mode, the calendar, and an
  explicit `request_resource` tool.
