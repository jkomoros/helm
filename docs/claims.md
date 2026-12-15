# Claims

## Why

The user gives agents the same corrections across hundreds of sessions: start in a
worktree, number the options, lead a PR with why. Each session learns it and
forgets it. Writing them all into `CLAUDE.md` by hand does not keep up, and an
agent that edits `CLAUDE.md` for him is writing its own rules.

A **claim** is one such steer, kept with the words the user typed that back it. helm
records them, shows the shaky ones as questions, and tells every new session the
ones that are settled. This note says what holds that together, what is built,
and what is not. Revisit it when any of the rules below starts to get in the
way: they are the point of the design, not an accident of it.

## The rules

1. **Only words the user typed are evidence.** An agent's output, a tool result, a
   message from a sub-agent or a peer, and an agent-written memory are context
   at most. The seed's quotes that were not typed by him are left out on load. A
   prompt's origin is recorded on the event (`origin: human | agent | helm`) by
   the code path that made it, and only `human` is queued for reading. A prompt
   with no origin is not queued.
2. **An agent can propose, never decide.** The extractor's findings become
   proposals (`uncertain`, `proposed`) or one more quote under a claim that is
   already there. A quote counts only if it is, word for word, in the typed
   message. Words that go against an active claim open a question; they do not
   change the claim.
3. **A claim is never a permission.** No code that answers a permission request
   reads claims. A claim whose words touch an outward act (push, merge, post,
   deploy, delete, "without asking") is **held**: on record, and told to no
   agent until the user releases that one claim. Releasing it tells agents his
   preference. The permission card still comes to him.
4. **helm never writes to a hand-written `CLAUDE.md` or `AGENTS.md`.** The
   instructions are a separate document, generated from the active claims and
   added to a session's system prompt after the `claude_code` preset.
5. **The writer words; code decides.** An Opus session rewrites the active
   claims as a document. Code keeps a line only if it ends with the id of a
   claim that is active now, adds any claim the writer left out in its own
   words, and never uses the writer's wording for a claim about an outward act.
   What a session is given is worked out from the claims at that moment, so a
   claim withdrawn a second ago is gone whatever the stored document says. The
   writer is shown statements only, never the quotes.
6. **The account rules hold.** Both agents run as ordinary sessions of the one
   driver, on the existing login: no API key, no direct call, no `claude -p`.
   They get no tools, no settings and no MCP servers, and any permission request
   they make is refused.

A claim is **active** (told to agents) when it is `consistent`, not held and not
proposed. Everything else is stored and waits.

## What is built

| Piece                                                                                                                                                               | Where                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| Tables: claims, quotes, append-only history, questions, the queue of typed messages, runs, instruction versions                                                     | `src/host/claims/store.ts`                |
| What counts as outward, which sessions a scope reaches                                                                                                              | `src/host/claims/policy.ts`               |
| Loading the seed (`deno task claims:import`, or the button in the view); safe to repeat                                                                             | `src/host/claims/seed.ts`                 |
| Reading typed messages for steers: batched, bounded per day, three tries per message                                                                                | `src/host/claims/extract.ts`, `engine.ts` |
| The instructions: written, checked, filtered per repository, kept with history in the database and as `data/claims/instructions.md` and `data/claims/history/vN.md` | `src/host/claims/instructions.ts`         |
| Origin on every prompt, capture, the two agents as bare sessions                                                                                                    | `src/host/host.ts`                        |
| The Claims view: questions, proposed, held, active, unsettled, gone, the instructions                                                                               | `src/client/claims-view.ts`               |

Budget, in `helm.config.json` under `claims` (defaults in
`DEFAULT_CLAIMS_CONFIG`): one run at a time; at most 12 readings and 6
rewordings in any 24 hours; a reading waits 10 minutes for more messages and
takes at most 20; the writer waits 90 seconds after the last change. With
`"claims": {"agents": false}` helm spends nothing on claims: messages still
queue, and the instructions are each claim in its own words. A trial start
(port 0) never runs them.

Scope is `global`, `repo:<name>`, or words. A proposal starts at the repository
it was said in. A scope that names repositories reaches those only; a scope in
other words ("when reviewing a PR") is passed on under a heading that says so,
for the agent to read.

## What is not built

Each of these is a design, not code. None has a stub that pretends to work.

- **Contradiction audit.** A background pass over the claims that finds pairs
  that cannot both hold, and opens a question for each. Today a conflict is
  found only by the seed, or when the extractor reads words against an active
  claim. It would be a third kind of run with its own daily bound, and like the
  extractor it could only open questions.
- **A reviewer that flags an agent acting against a claim.** A read-only pass
  over a session's log that puts a note in front of the user ("this session merged
  main into its branch; `rebase-not-merge` says not to"). It must never
  interrupt the session or answer a card: it reports, and its report is agent
  output, so it is not evidence for anything.
- **Scope inference.** Deciding from the words whether a steer holds everywhere.
  The extractor's guess is kept as a note on the proposal and nothing acts on
  it; widening is an edit the user makes.
- **Periodic re-mining.** Reading transcripts from outside helm again, as the
  seed was made. The loader accepts a new seed directory and keeps what is
  settled, so a re-mine is a new `claims.json` and one more load.
- **Per-claim version of what a session was told.** A session's log does not yet
  record which instruction version it started with.

## Known debt

- The page can forge a human. Anything that can reach helm's WebSocket with the
  local key or an allowed login can send a `prompt` or a `claim-add`, and helm
  takes it for the user. That is the Permissions debt in the README, not new here,
  and claims inherit it: an agent that could do that could also answer its own
  permission cards.
- "Outward" is a list of words. It is broad on purpose (a wrong match costs one
  press), and a steer that grants something in words not on the list would be
  told to agents once the user confirmed it. The preamble of the instructions says
  they grant nothing, and nothing in helm treats them as a grant.
- A typed message is queued whole. A human who pastes an agent's text into a
  prompt has typed it, as far as helm can tell.
- Nobody has reviewed the seed. It is loaded as it stands: 64 claims active, the
  rest waiting in Questions, Held and Unsettled.
