# A vendor CLI too old: pause, update, resume

The user's ask: when a provider's CLI is too old for what a session asks of it,
helm should handle it, for Claude, Codex and Antigravity. Before, every turn
failed with "API Error: 400 Claude Code 2.1.207 does not support this model;
version 2.1.280 or newer is required. Run 'claude update' …", the user had to
notice, update the CLI in a terminal, and type "try again" to each session. Even
then the sessions kept failing: helm's long-lived provider processes keep
running the binary they were started from, so only a restart of helm cleared it.

## Recognising it

When a turn ends, helm reads the errors it ended on (`turnErrorText`, as for a
usage limit, docs/limit-stop.md) and `parseOutdatedCli`
(`src/host/cli-update.ts`) says whether one is a CLI too old. The words are
matched loosely, since each vendor words it its own way: "version X or newer is
required", "requires a newer version", "CLI is too old / out of date /
unsupported", "run `claude update`", "please upgrade to the latest". Only a
turn's error is read, never an agent's own words. The version the failing
process ran is read where it follows the agent's name or "version" (never a
model's number, "gpt-5.5"), and the version needed where it is followed by "or
newer".

At startup the same look is taken at every idle or errored session with no wait,
so a stop logged before a restart is paused too (and, the processes being fresh,
usually resumed at once).

## The binary helm runs

Which binary: the one the config names (`claudeExecutable`, `codexExecutable`,
`antigravityExecutable`), else the newest by `--version` of the copies installed
in the usual places and on `PATH` (`newestBinary`, chosen at startup). A Mac can
hold several (the native installer's `~/.local/bin`, Homebrew's, an npm global),
and `claude update` in a shell updates the one that shell finds: helm took the
first that existed, and on one Mac it stayed on a stale copy through the user's
update and a restart.

helm looks at that binary (`probeBinary`): what it resolves to through any link,
when that file was written, and what `--version` says. These make its identity.
helm looks at startup, every 5 minutes, after a stop, and after an update. The
banner says which binary it runs, and its version.

When the identity changes, every live process of that provider was started from
the old binary. Each is let go (`release`, as the idle release does) once its
turn is over and nothing runs in its background; the session's next turn starts
the binary on disk. So an update under helm, by the user or by the CLI's own
auto-updater, takes effect with no restart of helm.

## Pausing and resuming

A stop pauses the session with a wait of helm's own (docs/self-park.md): one
`helm` condition, `cli-updated`, on the provider, with `was` the version that
failed, and an `outdated` field on its `helm.wait` event. The session's process
is let go at once, whatever is on disk. The condition is met when the binary on
disk is no longer that version. So:

- Already updated on disk (the process was older than the binary): the condition
  holds at the next look, and the session resumes at once, with no tap.
- Still too old on disk: helm runs the update itself (below); if that does not
  make it new enough, it waits, and the banner asks for the update.
- A second stop on a binary that has not changed since the first waits on the
  binary's identity changing, not on a version: the version an error names may
  not be the binary's, and this way a retry never loops.

The wake is the carry-on prompt: "Your last turn failed because Claude Code was
too old for it. It has been updated to 2.1.353, and helm has started it afresh.
Carry on where you stopped." A message from the user ends the pause and resumes
it at once, as any wait; **Wake now** resumes it saying the binary may still be
too old. Like `update-applied`, the condition does not wait on the user, so the
paused sessions are not each in Needs you: one banner asks, for all of them. No
agent can park on `cli-updated` (it is not in `HELM_ACTIONS`).

## The banner, and Update

While any session is paused on a provider, the page shows one banner for it:
"Claude Code 2.1.207 is too old: needs 2.1.280+ · 3 sessions paused". Its ⓘ says
which binary helm runs and what it resolves to, its version, the error, and what
Update runs. **Update** runs the vendor's own update command (`update` in
`ProviderFacts`, `src/host/providers.ts`): `claude update`. helm runs it by
itself too, as soon as a stop finds the binary on disk still too old, at most
once every 30 minutes a provider (`#autoUpdateCli`): the user asked for helm to
"handle that kind of error and update automatically", and the vendor's own
updater on the vendor's own binary is what they would run anyway. Update on the
banner (the `update-cli` command) runs it again on the user's tap. Either way
helm then looks at the binary again; if it changed, the old processes are let go
and the paused sessions resume. If the command failed, or changed nothing, the
banner says so, and keeps Update.

Codex and Antigravity have no update command helm knows of (Codex is installed
by npm or Homebrew, Antigravity by its own installer), so their banner says to
update it the way it was installed; helm sees the change within 5 minutes and
resumes the sessions just the same.

helm never reads a credential file or calls a vendor API for any of this: it
runs the vendor's binary with `--version` and its own update command.
