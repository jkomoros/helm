# Claims

## Why

The user gives agents the same corrections across hundreds of sessions: start in a
worktree, number the options, lead a PR with why. Each session learns it and
forgets it. Writing them all into `CLAUDE.md` by hand does not keep up, and an
agent that edits `CLAUDE.md` for him is writing its own rules.

A **claim** is one such steer, kept with the words the user typed that back it. helm
records them, works out which are both load-bearing and shaky, puts those in
front of him as questions, and tells every new session the ones that are
settled. This note says what holds that together, what is built, and what is
not. Revisit it when any of the rules below starts to get in the way: they are
the point of the design, not an accident of it.

## The rules

1. **Only words the user typed are evidence.** An agent's output, a tool result, a
   message from a sub-agent or a peer, and an agent-written memory are context
   at most. Every input event carries `native.origin`, set by the host path that
   made it (`InputOrigin` in `src/host/types.ts`: `human`, `relay`, `bus`,
   `system`). Only `human` is queued to be read for steers. A `relay` is the
   same words again, already read where they were typed, so it is neither a
   second steer nor a repetition; `bus` and `system` are never evidence. The
   agent's turn a message answered is kept beside the quote as context, and
   shown, and never counted.
2. **An agent proposes, never decides.** What the extractor finds becomes a
   proposal (`uncertain`, `unscreened`, held) or one more quote under a claim
   already there, and a quote counts only if it is, word for word, in the typed
   message. What the gardener says becomes a link nobody has confirmed, a
   suggestion, or a question. No agent's output activates a claim, confirms a
   link, settles a question or releases a hold: those paths take a command from
   the page.
3. **Every new or reworded claim is held until the user says which kind it is.** At
   confirm time he picks: about how agents work (it is told to agents), or
   touching an outward act (it is kept on record and told to no agent; see rule
   4). A word list (`looksOutward`) only pre-selects the second button and never
   decides. New words, or the same words reaching somewhere new, are held again.
   The one exception is the first seed load, below.
4. **A claim is never a permission.** No code that answers a permission request
   reads claims. And a claim never stands in for his go on an outward act: one
   he has marked outward is told to no agent, and cannot be released. See "An
   outward claim and the tap" below for why, and for the design that would let
   one be told.
5. **helm never writes to a hand-written `CLAUDE.md` or `AGENTS.md`.** The
   instructions are a separate document, generated from the active claims and
   added to a session's system prompt (also written to
   `data/claims/instructions.md`).
6. **Code writes the document; a model only drafts lines.** The preamble and
   every heading are code's words (a heading comes from a claim's scope), and
   each claim is one capped line with no markup, ending in its id. That
   deterministic document is live as soon as the claims change. An Opus session
   may draft a tighter line per claim; a drafted line is used only after the user
   has read it beside the claim and approved it, and only while the claim's text
   and scope are what they were then.
7. **An option's words never become a claim.** A question's options carry
   `effects` (keep, withdraw, narrow, replace) per claim. Picking one fills in a
   preview; what is applied is a decision per claim, recorded with the answer. A
   narrowed claim is the words the user types. An answer can be taken back
   (`reopen`), which restores each claim nothing has changed since and leaves
   one that has (reworded, moved, released) exactly as it is.
8. **The account rules hold.** The three agents (extractor, writer, gardener)
   run as ordinary sessions of the existing driver, on the existing login: no
   API key, no direct call, no `claude -p`. Their sessions have role `claims`,
   no tools, no settings and no MCP servers; they refuse further prompts and
   refuse any permission request. `claims.agents` is **off by default**: helm
   spends no quota on claims until the config says so.

A claim is **active** (told to agents) when it is `standing`, not held, not
marked outward, and its integrity is `owner` or `trusted`. Everything else is
stored and waits. The extractor and the writer are shown active claims only, so
a held or rejected claim's words cannot come back in through them.

## The model

| Thing    | What it is                                                                                                                                                                                       |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Claim    | `text`, `kind`, `scope {repos, providers, when}`, `load`, `integrity`, `author`, `held`, `outward`, `flagged`, `replaces`, `supersededBy`, `retracted`, `beside`, `sources`; `status` is derived |
| Source   | The user's words verbatim, `stance` for or against, the agent turn they answered (context only), where and when typed                                                                                |
| Link     | A typed edge between two claims: `restsOn`, `refines`, `conflictsWith`, `related`; who stated it, why, and `proposed`, `confirmed` or `rejected`. Only confirmed links count                     |
| Context  | Something the user typed about a claim, a link, a question or a whole group. Shown, and handed to the gardener above everything else                                                                 |
| Question | Two or more claims that pull apart, or one that is unclear; sides with quotes; options with effects; an answer of per-claim decisions                                                            |
| Wording  | A model's drafted line for one claim, tied to a digest of that claim's text and scope                                                                                                            |
| Proposal | The gardener's suggested merge, scope or load for a claim. Accepting a scope change re-holds the claim; accepting a merge keeps both on record                                                   |
| Score    | `priority = load × uncertainty`, with every part named in `reasons`. Worked out in one place, `src/host/claims/score.ts`                                                                         |

**Load** is how much rides on a claim: what was first judged, how many claims
rest on it through confirmed links, how often it was said, whether it touches an
outward act, and whether agents are held to it now. **Uncertainty** is how
likely it is to be wrong as written: unsettled or disputed, worded by a model,
from the seed and not yet confirmed, said against, in a confirmed conflict,
confirmed long ago, or resting on a claim that is itself shaky. The Questions
tab is ordered by it, the Hotspots tab draws it, and the gardener is shown the
highest first.

## What is built

| Piece                                                                                                           | Where                                          |
| --------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| The ledger (claims, sources, links, append-only history) behind `ClaimLedger`, and helm's own bookkeeping       | `src/host/claims/store.ts`                     |
| What may be told, what reads as outward, which sessions a scope reaches                                         | `src/host/claims/policy.ts`                    |
| Priority                                                                                                        | `src/host/claims/score.ts`                     |
| Loading the seed (`deno task claims:import`, or the button)                                                     | `src/host/claims/seed.ts`                      |
| Reading typed messages for steers: batched, bounded per day                                                     | `src/host/claims/extract.ts`                   |
| The gardener's prompt and the checks on its answer                                                              | `src/host/claims/gardener.ts`                  |
| The instructions and drafted lines                                                                              | `src/host/claims/instructions.ts`              |
| Everything that changes a claim, scheduling and budgets                                                         | `src/host/claims/engine.ts`                    |
| Origin on inputs, capture, claims sessions, the commands                                                        | `src/host/host.ts`, `src/web/protocol.ts`      |
| The page: Questions, Hotspots (graph and list), Proposed, Held, Active, Unsettled, Gone, Gardener, Instructions | `src/client/claims-view.ts`, `claims-graph.ts` |

**The seed.** The first load keeps a claim active only if the seed has it
consistent, it rests on words the user typed, and it does not read as outward. Those
are marked `trusted`: shown as "from seed, not yet confirmed by you", counted in
uncertainty, and raised to `owner` only by his confirming them. Everything else
is held or a question. A second load is refused as a first load; later seeds
bring proposals only. The page loads in two steps: it first counts what a load
would do (how many claims would be told to agents at once, unread), and loads
only on a second press. The label "typed by the user" on a seed quote is the seed
file's own say-so; nothing checks it against a transcript, so whoever can write
`data/claims-seed` before the first load can plant an active claim. That is the
same trust helm places in its data directory everywhere.

**An outward claim and the tap.** The user's ruling (2026-12-15): helm's default
mode stays `auto`, and a released outward claim must never substitute for his
tap; each act it covers (push, merge, open or close a PR, post, deploy, delete)
must still raise a held-act card, even where the mode's classifier would have
answered. This branch does not build that, so it takes the fallback he named:
**every claim marked outward is kept on record and told to no agent**
(`isActive` in `policy.ts`; `release-hold` refuses it). The design, for when it
is built:

- The host, not the claim, holds the act. The driver registers a `PreToolUse`
  hook (it sees every tool call whatever the mode) for a session whose
  instructions include an outward claim. A call the recogniser matches is sent
  to the same held-act path a permission request takes, with the card naming the
  claim, and waits for the tap.
- The recogniser is a list in code over the tool name and input: `Bash` commands
  that run `git push`, `git merge` into a default branch,
  `gh pr
  create|merge|close|comment`, `gh release`, `rm -r`, a deploy script;
  any MCP tool not marked read-only. It will miss an act phrased another way (a
  script that pushes, `curl` to an API, a tool helm has not seen).
- A miss must fall to the mode's ordinary behaviour, never to "the claim allowed
  it". So the claim's line would say in so many words that it grants nothing,
  and no code path may consult the claim to answer a card.
- Not built because it cannot be verified without live calls: whether a hook's
  "ask" reaches helm's `canUseTool` in `auto` mode is a question about the
  vendor binary, and Codex needs its own equivalent.

**The gardener.** Propose-only, an ordinary helm session on the gardener model
(Opus). It runs a while after the claims change (`gardenerDelayMinutes`) and on
a sweep when nothing has (`gardenerSweepHours`), is shown at most
`gardenerBatchClaims` of the highest-priority claims with their links and the user's
notes, and is bounded by `maxGardenerRunsPerDay` and `maxGardenerTokensPerDay`.
It adds no question beyond `maxOpenQuestions`, and none for a set of claims that
already has one open. The Gardener tab has the switch, "last ran / next run /
spent", and a "Look now" button. Its call goes through one function (`CallAgent`
in `engine.ts`), which is the seam for running it as a bus-spawned session
later.

The seed's questions came with answers that are words only: nothing says what
each would do to a claim. The gardener is shown up to 12 such open questions
whose claims are all in its batch, and may say what each answer means for each
claim. That is stored on the option (`effectsBy: "gardener"`) and does one
thing: it fills in the card's per-claim choices when the user picks that answer, for
him to change before Apply. So the seed's questions get filled in over several
passes, and with `agents` off they are not filled in at all. A claim withdrawn
or replaced can be brought back from the Gone tab; it comes back held.

All numbers are in `helm.config.json` under `claims`, with bounds
(`DEFAULT_CLAIMS_CONFIG`, `CLAIMS_CONFIG_BOUNDS`). One claims run at a time. A
trial start (port 0) never runs agents.

## Glidepath to the ACE wants engine

The ACE wants engine keeps claims too
(`app/docs/development/projects/wants-engine-unification/artifacts.md`, A1a to
A1e). helm's claims are meant to end up there, or to sync with it, so the ledger
uses its words wherever it has one and sits behind `ClaimLedger` (`write`,
`amend`, `addSource`, `addLink`, `setLinkState`, `history`), which names nothing
of SQLite's.

| helm                                                        | ACE claim                                     | Note                                                                                                                                                                                                              |
| ----------------------------------------------------------- | --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `text`                                                      | `text`                                        | Same. helm caps it far below ACE's bound: a steer is a sentence or two.                                                                                                                                           |
| `kind`                                                      | `kind`                                        | Same field. helm's values are free words for what a steer is about; ACE's come from the user model's item of understanding.                                                                                       |
| `sources[]`                                                 | `sources[]`                                   | Same role. ACE names a source with revision and coverage; helm's is a verbatim quote with session and event seq, which is a stricter thing (only the owner's typed words).                                        |
| `author`                                                    | author, and the want that owns it             | helm has no wants. `author` is `owner:<login>`, `seed` or `extractor`.                                                                                                                                            |
| `integrity`                                                 | `integrity`: `owner`, `trusted`, `unscreened` | Same three names and order; `trusted` means something weaker here. helm: typed or confirmed by the user; seed wording resting on his quotes, unread (ACE would call that `unscreened`); worded by a model and unread. |
| `statedAt`                                                  | time written                                  | Same.                                                                                                                                                                                                             |
| `scope {repos, providers, when}`                            | `scope`                                       | Same shape (conditions that must all hold) over different facets.                                                                                                                                                 |
| `replaces`, `supersededBy`                                  | `replaces`, `supersededBy`                    | Same. The old claim stays as history in both.                                                                                                                                                                     |
| links `{type, target}`                                      | `links` of `{type, target}`                   | `restsOn` and `related` are ACE's. `refines` and `conflictsWith` are helm's. ACE's `about` and `partOf` have no use here yet.                                                                                     |
| `beside` (seed pairs); else a source with `stance: against` | a claim stored `beside` the one it disputes   | Different shape, same fact. See the divergences.                                                                                                                                                                  |

**Divergences, and why.**

1. **Supersession.** ACE: a write supersedes a claim when it carries at least
   that claim's integrity. helm: only the user's act supersedes anything, whatever
   the writer's integrity, because here every writer but him is a model reading
   his words. helm's rule is the stricter case of ACE's with one owner and no
   trusted writers. But helm also changes a claim in place (`amend`: an edit, an
   accepted scope, an undo), where ACE only adds claims and supersedes by
   `replaces`, and only the host writes at `owner`. Moving means every in-place
   edit becomes a superseding claim, which changes the engine, not only the
   store.
2. **Dispute.** ACE stores the lower-integrity claim `beside` the one it
   disputes. helm has the mark, for two claims the seed found said both ways
   (`beside` names the other). But words typed against a claim later are kept as
   an `against` source on that claim, with a question, and are not a claim of
   their own. To move: each `against` source becomes an `unscreened` claim
   `beside` its target.
3. **`held`, `outward`, `flagged`.** ACE has no such fields; whether a claim may
   be acted on is the business of CFC labels and effects there. In helm they are
   plain columns enforced by ordinary code. This is the main CFC debt, below.
4. **`status`.** Derived in both, never stored (`statusOf` in `policy.ts`):
   `superseded` from `supersededBy`, `retracted` from the `retracted` mark,
   `disputed` from `beside`, `uncertain` from `unscreened` integrity, and
   `standing` otherwise. helm's `retracted` is a boolean set by the user's no, kept
   so the claim is not proposed again; ACE's carries who and when.

   A database written while helm stored `status` as a column is moved over when
   the store opens (`migrateStatus` in `store.ts`), in one transaction that
   drops the column last: rejected or withdrawn becomes `retracted`, uncertain
   becomes `unscreened` and held, disputed stands `beside` the claim it is
   linked against (or is `unscreened` when there is none), and a superseded
   claim with no replacement on record becomes `retracted`. Everything the move
   touches ends held, so it tells agents nothing new. Whatever goes wrong
   reading claims, a session still starts: it is given none of them and its
   transcript says so (`#claimsFor` in `host.ts`).
5. **`load` and links.** `load` is helm's own: ACE has no ranking of claims yet
   ("ranking by a standing shaper" is not built there). The links share type
   names only. A ACE link lives on the claim (at most eight), targets a record
   or a person by name and is host-checked at write, and `restsOn` carries a
   revision; helm's are rows between two claims with a proposed/confirmed state.
6. **Not carried at all.** ACE's `audience` (A1a) and integrity decay (A1d) have
   no counterpart here.
7. **Questions, wordings, proposals, context notes, runs.** helm's bookkeeping
   around the ledger, not claims. They stay in helm whatever keeps the ledger.

**What moving would need.** A person-scoped record in the wants engine to hold
these claims (one matter, "how I want agents to work"); a way to write at the
owner's integrity from helm's confirm (ACE allows that only to the host); the
`beside` conversion above; somewhere for `held`/`outward` to live, either as a
label CFC compares or as a field the engine leaves alone; and helm's link types
added to the fixed list or folded into `related`. The page would not change (it
talks to the snapshot); `store.ts` would be replaced; and the engine's in-place
edits would have to become superseding writes (divergence 1). The vocabulary is
aligned; the write model is not yet.

## CFC debt

The intended policy, in plain terms. Secret: nothing here is secret from the user;
the claims and quotes are private to him and leave the machine only inside
ordinary driver calls. Who may learn what: an agent learns the active claims
that reach its repository and provider, and nothing held, proposed, disputed or
rejected. What is released, and when: a claim's line, once the user has confirmed
its words and said it is about how agents work; an outward claim's line, never
(until helm can hold each act it covers for his tap). Integrity: only words with
the owner's integrity may become or change a claim; a model's words carry
`unscreened` until he endorses them.

Each of those is enforced in ordinary code, not by labels:

- `isActive` (policy.ts) is a declassification gate written as an `if`. Real
  CFC: the instructions document is an output whose label admits only claims
  endorsed by the owner, and `held` is a confidentiality label that only the
  owner's release removes.
- "Only human-typed input is evidence" is an integrity label on input events
  (`origin`), checked by one `if` in the host. Real CFC: the label travels with
  the text and only weakens, so an extractor's reading of it could never come
  out above `unscreened`.
- The extractor, writer and gardener are kept from deciding by which functions
  their output reaches. Real CFC: their outputs are low-integrity values that
  cannot flow into a claim's active state without an owner endorsement.

Suspected missing semantics: endorsement of a model-worded value by an owner's
explicit UI act, per item; and a label that a rewording invalidates.

## What is left

**Known debt, not fixed here.**

- The page can forge a human. Anything that can reach helm's WebSocket with the
  local key or an allowed login can send a `prompt` or a `claim-add`, and helm
  takes it for the user. That is the Permissions debt in the README, and claims
  inherit it.
- A typed message is queued whole. A human who pastes an agent's text into a
  prompt has typed it, as far as helm can tell.
- `relay` and `bus` origins are defined and refused as evidence, and nothing in
  this branch produces them: the agent bus does. A relay is not yet linked back
  to the claim its original words made.
- A claim confirmed as "about how agents work" is told to agents on the user's
  say-so; nothing checks that its words do not in fact ask for an outward act.
  The preamble says the lines grant nothing, and nothing in helm treats them as
  a grant.
- Nobody has reviewed the seed.

**Not built.** Each is a design, not code, and none has a stub that pretends.

- **A reviewer that flags an agent acting against a claim.** A read-only pass
  over a session's log that reports to the user. It must never interrupt a session
  or answer a card, and its report is agent output, so it is evidence of
  nothing.
- **Periodic re-mining** of transcripts from outside helm. A later seed load
  brings proposals only, so a re-mine is a new `claims.json` and one more load.
- **Which instructions a session was told.** A session's log does not record the
  claims revision it started with.
- **Holding outward acts for the tap**, so an outward claim can be told. The
  design is under "An outward claim and the tap".
- **Integrity decay with age.** The score counts an old confirmation as a little
  uncertainty; nothing demotes a claim.
- **The gardener on the bus.** It is a claims session today, behind the one call
  seam.
