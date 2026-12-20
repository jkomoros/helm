# API tokens, and where they may start sessions

`/api/v1` (`src/web/api-v1.ts`; types in `src/api/types.ts`, a typed client in
`src/api/client.ts`) is how another program on this machine reaches helm: a
tool, an orchestrator, a page of your own. It presents a scoped token as
`Authorization: Bearer helm_tok_…`. Tokens are minted and listed with
`deno task token` (`scripts/token.ts`) and kept, hashed, in
`<dataDir>/tokens.json` (`src/web/tokens.ts`).

A token is three things, each set when you mint it:

- **A workspace**: the sessions it sees and acts on (`--workspace <slug>`, or
  `*` for all).
- **Scopes**: which commands it may send: `read`, `sessions:write`,
  `needs:resolve`, `admin`.
- **Confinement**: where it may put a session, and how wide it may make one.

## Confinement

A session is started within what you wrote. A token starts a session, or moves
one to another directory, only inside the directories you named for it:

```
deno task token create --workspace proj-a --name "my ui" \
  --dir ~/Code/app --dir ~/Code/notes --max-mode edits
```

The rule, checked in `directoryFor` and `modeFor` of `src/web/api-v1.ts`:

- **Directory.** The `cwd` of `POST /api/v1/sessions`, and of
  `POST /api/v1/sessions/:id/move`, is resolved to its real path (symlinks
  followed, `..` taken out), and that path must be one of the token's
  directories or under one. A linked worktree of a repository whose primary
  checkout is inside one counts too: helm makes worktrees beside a repository,
  not in it, so a start with `worktree` set, and a later start in the worktree
  it made, both work. A token given only part of a repository is not given the
  repository's worktrees. Anything else is refused with 403
  `directory-forbidden`, the same whether the directory is out of bounds or not
  there at all. The directories are stored as their real paths as they were when
  you named them.
- **Mode.** A token has a ceiling: `plan`, `ask`, `edits`, `auto` or `bypass`
  (`--max-mode`; left out, `ask`). They name the widths of the providers' mode
  table (`PROVIDERS` in `src/host/providers.ts`), so one ceiling holds for every
  provider. A `mode` wider than the ceiling is refused with 403
  `mode-forbidden`: at the start, when set on a session later
  (`/sessions/:id/mode`), and when a move to another provider would arrive in a
  wider one. A start that names no mode takes helm's usual mode if that fits,
  else the widest of the provider's modes that does. `bypass` is only for a
  token with scope `admin`, and still needs `allowBypassPermissions` in the
  config.
- **Trust.** A token may not send `trustDirectory` (403 `trust-forbidden`).
  Being given a directory is not trusting what is in it: a repository's own
  settings, hooks and MCP servers load when an agent starts there, so the first
  session in a repository is one you start yourself, from the page. Until then a
  token's start there fails as `untrusted-directory`.
- **Sandbox.** A token may not send `sandbox: false` (403 `sandbox-forbidden`);
  it gets the sandbox your config sets.

Confinement is separate from scope, and no scope lifts it: a token with `admin`
is confined like any other. The local key and your own signed-in page are not
tokens and are not confined.

`GET /api/v1/info` tells a token its own `startDirs` and `modeCeiling`.

## A token with no directories

A token minted without `--dir` can start no session and move none; everything
else its scopes allow still works. Give it directories later, keeping its
secret, with

```
deno task token confine <token-id> --dir ~/Code/app [--max-mode edits]
```

which sets its directories and ceiling in place of what it had.

## Tokens minted before confinement

A token record written before this rule has no directories at all. It still
authenticates, reads, prompts and resolves, but it no longer starts or moves a
session (403 `token-unconfined`), and its ceiling is `ask`. Such a token was
able to start an agent in any directory on the machine, which is the hole the
rule closes, so helm does not go on honouring it unasked. It is not silent: helm
names each such token when it starts, `deno task token list` marks it
`dirs=UNSET`, and the refusal says what mends it: `deno task token confine`, as
above. The secret does not change, so the program holding it needs nothing new.

## What confinement does not cover

A token with `sessions:write` can still prompt, interrupt, archive and move
between accounts any session in its workspace, wherever that session works,
including one you started elsewhere yourself. One with `needs:resolve` can
answer what those sessions ask of you, a permission request among them. Keep a
workspace to the sessions its token should reach, and give `needs:resolve` only
to a program that should answer for you.
