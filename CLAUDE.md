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
  serves, and what launchd would start after a crash). Every change goes through
  a linked worktree, and lands with `git merge --ff-only` there.
- `deno task check` and `deno task test` must pass before a commit.
- A live session spends real subscription quota. Test against
  `test/fake-driver.ts` first; keep live prompts tiny and few.
- No build step and no framework: Lit elements, light DOM, manual
  `requestUpdate()`.
- Do not run `scripts/launchd.sh` or `scripts/tailscale-serve.sh` unasked: they
  change the machine, not the repo.
