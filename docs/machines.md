# More than one Mac

## Why

Every agent helm runs is a process on the Mac helm runs on, which today is the
laptop the user works at. A dozen of them make it slow. The agents should run on
another Mac on the tailnet, with the laptop left to show the page.

Moving helm alone is not enough. Much of what the agents are asked for is about
the Mac in front of the user: install this build of the app here, restart my dev
server, look at why this app is stuck. An agent on another Mac needs a way to
act on this one.

So there are three separate needs, in the order they pay off:

1. **Act on another Mac.** An agent runs commands on a Mac it is not on.
   Implemented here.
2. **Move helm.** Rare: a new Mac becomes the one helm runs on. Mostly possible
   today with the backup; the steps and what is missing are below.
3. **Run some sessions elsewhere.** Some projects live on one Mac and some on
   another, in one sidebar. Designed here, not built.

With 1 and 2 the laptop is already free of agents. 3 is for the projects that
have to stay behind.

## Words

- **Home**: the one Mac that runs the helm server. It has the database, the
  event logs and the address every page opens. There is exactly one.
- **Machine**: another Mac that has been linked to home, by a name such as
  `laptop`. It runs a small program, the _machine link_, and no server.

## One home, not several helms

The alternative is a whole helm on each Mac, with the page merging them. It was
not chosen: every feature that crosses sessions (the sidebar, the agent bus,
claims, moving a session, the backup) would need a merged version, and moving a
session between two databases is a distributed transaction. One home keeps one
log and one writer. The cost is that nothing works while home is down, so home
should be a Mac that stays on.

## The machine link

The link is one WebSocket that the machine opens **to** home, at `/machine` on
helm's tailnet address. It reconnects by itself.

Dialling out is the point:

- The laptop listens on nothing, and needs no Remote Login.
- It sleeps and changes networks. The side that comes and goes is the side that
  knows when to connect.
- It runs as a launchd agent in the logged-in user's session, so what it starts
  can open an app and use the login keychain. A command started over ssh often
  cannot do either, which matters for installing an app and for running Claude
  Code (need 3).

`ssh` from home to the laptop would need no code at all, and is still there for
anyone who wants it. Besides the above, it gives every agent on home the laptop
for good, where the link gives it to one session at a time.

### Linking a Mac

On the Mac to link, signed in to the tailnet as a login helm allows:

```sh
curl -fsSL https://<home>:4780/join | bash
```

That is all of it. The Mac needs no Deno, git, GitHub login or helm checkout:
home serves the script and its own code. It installs both, with a Deno of its
own, in `~/.local/share/helm-link`, links the Mac under its computer name
(`| bash -s -- laptop` names it), and keeps the link running from launchd. Run
it again to update it.

There is no code to carry across because the Tailscale login already proves who
is asking, and because of which way the trust goes: linking a Mac lets home's
agents act on _that Mac_, and gives the Mac nothing on home. No session can use
it until the human says so. The request that links must carry a header no web
page can send it, and is refused with an `Origin`.

By hand, from a helm checkout on the other Mac:

1. On home: `deno task machine add laptop`. It prints a code, once.
2. On the laptop, in a helm checkout:
   `deno task machine join https://<home>:4780`, and paste the code.
3. On the laptop: `deno task machine run` to try it, or
   `scripts/launchd.sh install machine` to keep it running.

`deno task machine remove laptop` on home ends it, at once for new commands. A
Mac linked later under the same name starts with no session allowed to use it.

`deno task machine note laptop test only; nothing lives here` gives a machine a
note, which agents see beside its name in `check_machines`, and the page in the
menu's tooltip. With no text it clears it.

**Linked is not a hint.** Every session has the tools, granted or not, so their
text says a linked Mac is for work the user sent there, or plainly about that
Mac. An agent that cannot find something here is not to guess it is on another
Mac and ask for it: it asks the user where it is. No prompt names the machines;
`check_machines` lists them when asked.

Home keeps only a hash of the code, in `data/machines.json`, so the backup holds
nothing that can pass for a machine. The machine keeps the code in
`~/.config/helm/machine.json`, readable only by its user.

### Who may connect

`/machine` goes through `authorize()` like everything else, so the request must
come from an allowed Tailscale login. It must also present the machine's name
and code. A request with an `Origin` is refused: only a browser sends one, and
no page has business there. The machine knows home by its HTTPS certificate, and
will not join an address that is not HTTPS (loopback excepted, for tests).

### A command

Every Claude session has two tools from helm:

| Tool             | What it does                                                                                           |
| ---------------- | ------------------------------------------------------------------------------------------------------ |
| `run_on_machine` | Runs a shell command on a machine, and returns its output.                                             |
| `check_machines` | Which machines it may use, which are connected, and the state and output of the commands it ran there. |

The command runs under `/bin/zsh -lc`, as the Mac's own user, with no terminal
and no input. It ends when the shell does: something it left in the background
keeps running and is not waited for. Output over 60,000 characters keeps its
start and end. A command past its time limit (10 minutes unless the agent says
otherwise) is stopped with its whole process group, and so is one whose session
the human stops or archives. What detached itself from the group (an app that
`open` started, a service) is not.

**A lost link is not a failed command.** The laptop may sleep in the middle of
an install. The command carries on, and the machine keeps the result until home
says it has it. The agent is told after a minute without a link that contact was
lost, that the command may still be running or done, and to use `check_machines`
before repeating it. The same holds when it is home that restarted. A machine
that says nothing for 50 seconds counts as gone, whatever its socket says: a
sleeping Mac's stays open. Only the end of the link program itself ends a
command with it, and home then reports that how far it got is unknown.

## Authority

Two separate things must both be true for a command to run:

1. **The human gave this session this machine.** Off for every session, turned
   on from the session's menu ("Machines it may use") and taken back there,
   which also stops what the session is running on it. Only a command from the
   page does this; no tool does. It is written in the session's transcript. A
   session made from a sub-agent starts without it.
2. **The session's permission mode lets the call through.** `run_on_machine` is
   not on helm's list of tools that need no permission. It goes through Claude
   Code's own check exactly as `Bash` does: "Ask" holds it for an answer with
   the whole command on the card, and "Auto" has the classifier judge it.

A sandboxed session cannot be given a machine: commands there run outside any
sandbox, so it would be a way out of it.

Every command is in the session's log, as any tool call is, and in the machine's
own log, with the session that asked.

### What this adds to the permissions debt

The README says that an agent helm runs can reach helm, if it goes looking for
the local key or forges the login header, and can then answer its own held acts.
It could in the same way give itself a machine. So **linking a Mac puts it
within reach of a deliberate attacker among home's agents**, where before only
home was. The grant stops an agent that does not go looking. This is the same
weakness with a wider reach, and the fix is the same one: put the host where
agents cannot reach it. Until then, link only Macs you would let home's agents
use.

## Moving helm to another Mac

Rare, so it is steps and not a button. Home moves, with every session.

1. On the new Mac: install Claude Code and Codex and sign in to the same
   profiles; clone helm; clone the repositories at the **same paths** under the
   same home directory. A session's directory is an absolute path.
2. On the old one: `scripts/launchd.sh uninstall`, then `deno task backup`.
   **Stop the old helm before starting the new one, and never start it again on
   that data.** Two would both resume the same sessions.
3. Copy each Claude profile's `projects/` directory across, and each Codex
   home's `sessions/`. Without it an agent cannot resume, because that is its
   own memory of the conversation.
4. On the new one: clone the backup as `data/`, `deno task restore`, copy
   `helm.config.json`, `scripts/launchd.sh install`, and
   `scripts/tailscale-serve.sh add`.
5. Link the old Mac as a machine, and run `deno task machine join` again on the
   others with home's new address. Their codes still hold.

What is missing, in the order worth building:

- A session whose transcript did not come should be started from helm's own
  record, as a move between providers is (`handoff.ts`). Today it fails to
  resume.
- A `home` marker in the data directory, naming the Mac it belongs to, so a helm
  that finds another's refuses to start. That makes step 2's warning a check.
- Paths that differ between the Macs. Not worth it until it happens.

## Sessions on another machine (not built)

The same link carries it. A machine that has been told it may (`sessions` in its
own configuration, off by default) runs the provider drivers, and home has a
`RemoteDriver` for it.

- **The seam is `AgentDriver`.** Its calls, events and permission requests are
  already plain data. `RemoteDriver` sends calls over the link, and the machine
  runs the real Claude or Codex driver. The log, held acts, the bus and the page
  do not change: home still writes every event and holds every act.
- **A session has a machine**, null for home, beside its profile. Profiles,
  models, accounts and limits belong to a machine too: `~/.claude` on two Macs
  is two logins.
- **Moving a session between Macs is the move there is**, with `machine` added
  to `SessionPlace`. Between Claude profiles the transcript goes over the link;
  otherwise the new agent reads helm's record. The directory must exist on the
  other side, and helm does not copy repositories: uncommitted work stays where
  it is, and the move must say so.
- **A project's machine is remembered**, as recent directories are, so a new
  session in a project starts where that project lives.
- **Events need a cursor.** The machine numbers and keeps them until home has
  stored them, as it keeps a command's result now. Nothing may be lost when the
  laptop sleeps mid-turn.

What has to change in the host first: it looks at the session's directory itself
(that it exists, its repository, its pull requests), and asks a driver `isLive`
synchronously. Those become questions for the session's machine.

It is worth little until a second Mac is in daily use.

## Not done yet

- Stopping a sub-agent does not stop a command it has running on a machine.
  Stopping the session does.
- Copying files. An agent can have the machine fetch (`git`, `curl`, `scp`), but
  there is no tool for it.
- Output arrives when the command ends, not as it runs.
- helm does not know which machine the page is open on, so "this Mac" means
  something to an agent only through the machine's name.
- A machine's copy of helm is updated by running the join line again, on that
  Mac or from a session over the link. Over the link the command's result is
  lost, because the last thing it does is restart the link.
