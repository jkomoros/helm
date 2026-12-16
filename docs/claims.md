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

**Revisited 2026-12-15: confirm mode.** The user asked to ramp up slowly and to be
mostly in a confirm mode: a few high-leverage things at a time that he can
affirm, with helm working out where his steers contradict and how to make them
cohere. Three things changed. A seed load now tells agents nothing (rule 3 lost
its exception). An agent may now draft a claim's words and scope, including a
condition in words, as a resolution or on a question's answer (rule 7 was
rewritten). And the page opens on a queue, **Next**, ordered for a plain yes
first. Rule 2 did not change: every path that makes anything true of a claim
still takes a command from the page.

**Revisited 2026-12-16: a claim is a nudge.** The user found the page asking him
about things that were really feature requests for a product (most often helm
itself), or things a mechanism should enforce. And he found himself repeating
the same nudges, which is the best sign one is worth offering. Two things
changed. Every mined item now has a **class**, and only a nudge is a claim: the
other two are set aside (see "A claim is a nudge"). And a model's wording of
something he said once waits quietly until he says it again in another session
(see "Offered on repetition"). No rule below changed. Setting aside is the one
thing an agent's output now does to a claim's row by itself, and it is a
demotion only: it can take a claim nobody affirmed out of the queue, and can
never change what agents are told.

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
   proposal (`uncertain`, `unscreened`, held), an item set aside as not a claim,
   or one more quote under a claim already there, and a quote counts only if it
   is, word for word, in the typed message. An agent's class may set aside a
   claim that nobody has affirmed and no agent is told, and nothing else; for
   any other claim it is a suggestion on a card. What the gardener says becomes
   a link nobody has confirmed, a suggestion, a question, a recommendation to
   affirm, or a drafted resolution. Its reply to something he typed is shown
   under his words and is nothing more. No agent's output activates a claim,
   confirms a link, settles a question, applies a resolution or releases a hold:
   those paths take a command from the page.
3. **Every new or reworded claim is held until the user says which kind it is.** At
   confirm time he picks: about how agents work (it is told to agents), or
   touching an outward act (it is kept on record and told to no agent; see rule
   4). A word list (`looksOutward`) only pre-selects one of the two and never
   decides, so the common case is one press. The list is narrow on purpose: it
   matches words that name an outward act (push, merge or land, deploy, publish,
   post or send to someone, delete, open or close a pull request) and no common
   verb or noun alone, because a miss costs him one more press while a false
   match makes the less likely answer the primary button. New words, or the same
   words reaching somewhere new, are held again. There is no exception: a seed
   load brings every claim in held.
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
7. **An agent may draft a claim's words; they become a claim, at `owner`
   integrity, only by the user pressing apply on a card that showed him those exact
   words.** A draft lives in a resolution's alternative or on a question
   option's `narrow` effect, and is not a claim, a quote or a line in the
   instructions. He can change the words before pressing; history records what
   was drafted, by whom, and whether he changed it. The host applies only what
   the stored draft names, change for change: the page may alter the words and
   scope of a drafted revision and say which kind each claim is, and nothing
   else (`resolve` in `engine.ts`). A resolution is refused once a claim it
   names has been reworded, moved or withdrawn since it was drafted. Drafted
   words are never stored as a quote of his: the claim made from them carries
   the quotes of the claim it came from. An option's label is still only a
   label. An answer can be taken back (`reopen`), which restores each claim
   nothing has changed since and leaves one that has exactly as it is; an
   applied resolution has no one-press undo.
8. **The account rules hold.** The agents (extractor, writer, gardener, and the
   one that replies to what he types about a claim) run as ordinary sessions of
   the existing driver, on the existing login: no API key, no direct call, no
   `claude -p`. Their sessions have role `claims`, no tools, no settings and no
   MCP servers; they refuse further prompts and refuse any permission request.
   `claims.agents` is **off by default**: helm spends no quota on claims until
   the config says so.

A claim is **active** (told to agents) when it is `standing`, not held, not
marked outward, not set aside, and its integrity is `owner` or `trusted`.
Everything else is stored and waits. The writer is shown active claims only. The
extractor is shown every nudge in play, told or waiting, so that a repeat lands
under the claim it repeats; why that is safe is under "Offered on repetition". A
retracted or replaced claim is shown to no agent.

## The model

| Thing      | What it is                                                                                                                                                                                                                                         |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claim      | `text`, `kind`, `class`, `classBy`, `sentAt`, `scope {repos, providers, when}`, `load`, `integrity`, `author`, `held`, `outward`, `flagged`, `replaces`, `supersededBy`, `retracted`, `beside`, `sources`; `status` is derived                     |
| Source     | The user's words verbatim, `stance` for or against, the agent turn they answered (context only), where and when typed, and `told`: whether that session's agent already had the claim                                                                  |
| Link       | A typed edge between two claims: `restsOn`, `refines`, `conflictsWith`, `related`; who stated it, why, and `proposed`, `confirmed` or `rejected`. Only confirmed links count                                                                       |
| Context    | Something the user typed about a claim, a link, a question or a whole group. Shown, and handed to the gardener above everything else                                                                                                                   |
| Question   | Two or more claims that pull apart, or one that is unclear; sides with quotes; options with effects; an answer of per-claim decisions                                                                                                              |
| Wording    | A model's drafted line for one claim, tied to a digest of that claim's text and scope                                                                                                                                                              |
| Proposal   | The gardener's suggested merge, scope or load for a claim. Accepting a scope change re-holds the claim; accepting a merge keeps both on record                                                                                                     |
| Resolution | An agent's draft of how claims that pull apart could cohere: one to three alternatives, each a set of per-claim changes (`keep`, `withdraw`, `revise` with drafted words or scope, `add` a claim split off another), applied whole or not at all   |
| Reply      | An agent's answer to a note the user typed on a claim, a question or a resolution. Shown under the note; never evidence. `outcome` is helm's own record of what it did with the rest of the answer (set a proposal aside, suggested it, kept no draft) |
| Next       | The queue: everything waiting for him, ordered by `nextQueue` in `score.ts`, each item with its `rank` and the reasons for it                                                                                                                      |
| Score      | `priority = load × uncertainty`, with every part named in `reasons`. Worked out in one place, `src/host/claims/score.ts`                                                                                                                           |

**Load** is how much rides on a claim: what was first judged, how many claims
rest on it through confirmed links, how often it was said, whether it touches an
outward act, and whether agents are held to it now. **Uncertainty** is how
likely it is to be wrong as written: unsettled or disputed, worded by a model,
from the seed and not yet confirmed, said against, in a confirmed conflict,
confirmed long ago, or resting on a claim that is itself shaky. The Questions
tab is ordered by it, the Hotspots tab draws it, and the gardener is shown the
highest first.

**The queue** is a second ordering, for confirm mode: what is most worth a
minute of his and most likely a plain yes. A claim waiting for his yes ranks by
its load, how often and in how many sessions he said it, and whether the seed
found it consistent; it sinks when nothing he typed backs it, when he said
something against it, or when it clashes with a claim not yet settled. It
**rises** when it clashes with a claim he has affirmed, since that clash is now
about what agents are told. A drafted resolution, a question whose answers say
what they do, and the gardener's recommendation all rank above the rest. A claim
with a resolution or a question open about it is decided on that card and has
none of its own. A model's wording he has said in fewer than
`offerAfterSessions` sessions has no card yet, and nothing set aside ever has
one. It is arithmetic over the record, so it is the same with `claims.agents`
off.

## What is built

| Piece                                                                                                                                                                            | Where                                          |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| The ledger (claims, sources, links, append-only history) behind `ClaimLedger`, and helm's own bookkeeping                                                                        | `src/host/claims/store.ts`                     |
| What may be told, what reads as outward, which sessions a scope reaches                                                                                                          | `src/host/claims/policy.ts`                    |
| Priority, and the queue                                                                                                                                                          | `src/host/claims/score.ts`                     |
| Loading the seed (`deno task claims:import`, or the button)                                                                                                                      | `src/host/claims/seed.ts`                      |
| Reading typed messages for steers: batched, bounded per day                                                                                                                      | `src/host/claims/extract.ts`                   |
| The gardener's prompt, which claims it is shown together, and the checks on its answer and on any drafted resolution                                                             | `src/host/claims/gardener.ts`                  |
| Replying to what he types about a claim                                                                                                                                          | `src/host/claims/say.ts`                       |
| The instructions and drafted lines                                                                                                                                               | `src/host/claims/instructions.ts`              |
| Which instructions each session was told, and the note when they change                                                                                                          | `src/host/claims/told.ts`                      |
| Reading the hand-written CLAUDE.md and AGENTS.md files, to leave out what they already say                                                                                       | `src/host/claims/handwritten.ts`               |
| Everything that changes a claim, scheduling and budgets                                                                                                                          | `src/host/claims/engine.ts`                    |
| Origin on inputs, capture, claims sessions, the commands                                                                                                                         | `src/host/host.ts`, `src/web/protocol.ts`      |
| The page: Next, Told, Waiting and Not a claim; under More, On record only, Questions, Hotspots (graph and list), Gone, Gardener, Instructions. Keys on Next: `y` `x` `j` `k` `r` | `src/client/claims-view.ts`, `claims-graph.ts` |

**A claim is a nudge.** Every item has a `class` (`ClaimClass` in `types.ts`):
`nudge`, a preference, correction or assumption about how agents work that an
agent can follow by being told; `feature`, a request to change what one product
does; `mechanism`, a wish for something to be enforced by a hook, a guard, a
flag or a check. The definitions, with the hard cases, are one text
(`CLASS_RULES` in `extract.ts`) used in both prompts: "never force-push" is a
nudge, though a guard could hold it too; in doubt between nudge and mechanism it
is a nudge; a decision about one product's behaviour is a feature. An item
nobody has classed reads as a nudge, so everything on record before this is what
it was.

- **Set aside.** Anything but a nudge is set aside (`isAside` in `policy.ts`):
  kept on record with his quotes, held, with no score, on no card, about no
  question, in front of no gardener, and told to no agent (`isActive` refuses
  it, and so do `confirm` and `release-hold`). It shows on the **Not a claim**
  tab, so nothing vanishes silently. An open question left about nothing but
  set-aside items is closed, and a drafted resolution about one goes stale.
- **Who may class.** The extractor classes what it finds; a new non-nudge is set
  aside from the start. The gardener may name held claims that are not nudges
  (`classes` in its answer), and whatever else it says about a claim it named is
  not read. The agent that answers a note may name the one claim the note is
  about (`class` in its answer), on the same terms. An agent's class takes
  effect by itself only for a claim that is not `owner`, not active and not
  sorted by him (`#mayClass` in `engine.ts`): then nothing agents are told can
  change. For a claim he affirmed it becomes a suggestion card (a proposal of
  kind `aside`), and only his yes sets it aside; his no records that it is a
  claim, and no agent asks again. That is one rule with two callers (the
  gardener's pass and the reply), and neither has any other way to change a
  claim's row.
- **His own press.** Every affirm card has "Not a claim: it is a feature request
  / enforce it mechanically" (`set-aside`), and every set-aside item has "It is
  a claim after all" (`reclaim`: back as a proposal, held, and offered). Either
  records him in `classBy`, which outranks any agent: `readSuggestions` drops a
  class for a claim he sorted. The newest eight things he sorted, with the class
  he gave, are shown to the extractor and the gardener as examples
  (`sortedByHuman`), so the sorting follows his corrections. A repeat of
  something he set aside lands as a quote under it and is not proposed again.
  With agents off no model classes anything, and his press still works.
- **Send it to be built.** A set-aside item has a press that opens the page's
  Feedback box filled with his quotes under a tag (`buildRequest` in
  `claims-view.ts`). Nothing is sent by the press: he reads it, may change it,
  and sends it, so it reaches helm's orchestrator down the existing feedback
  path as a message he typed. Once it has gone the item is marked `sentAt` and
  the press is not offered again. A typed message that begins with the tag is
  not read for steers a second time (`capture`).

**Offered on repetition.** The more often he gives a nudge, the more it should
be offered.

- **Repeats accumulate.** The extractor is shown every nudge in play, the told
  ones first and then the waiting ones, each marked `told` or `waiting`, so
  saying a pending proposal again adds a quote under it and makes no second
  proposal. That is safe because a quote changes nothing about a claim, a quote
  still counts only if it is word for word in the message he typed, and the
  extractor has no tools: being shown a held claim's words lets it do nothing
  with them. Words typed against a waiting claim sink its card; only against a
  claim agents are told do they raise a question.
- **The threshold.** A claim whose wording is a model's (`unscreened`) gets a
  card on Next once its backing quotes come from at least `offerAfterSessions`
  distinct sessions (default 2, from 1 to 10). Until then it waits on the
  Waiting tab, which says so. Offered after one saying all the same: a claim
  judged high load (wrong, it loses work), one that clashes with a claim he
  affirmed, one the gardener would affirm next, and one he said is a claim after
  all. A seed quote counts by its transcript, so the seed's claims count as
  repeats with nothing special; a seed claim found consistent (`trusted`) and a
  claim he typed are offered as before. The card says how often and where ("3
  times, in 3 sessions: twice in helm, once in app") and ranks higher with each
  further session (`repeated:` in the card's reasons).
- **Scope from where it was said.** `suggestedScope` in `score.ts`, code and no
  model: every backing quote from one repository suggests that repository; two
  or more suggest everywhere, unless his own quoted words name just one of them.
  Only repositories move; a provider or a condition in words stays. It is a
  pre-selection on the card, and his yes applies the claim where the card then
  says (`confirm` takes the scope).
- **Affirmed, and still repeated.** A quote for a claim agents are told, typed
  after he affirmed it in a session whose latest `helm.instructions` record
  holds that claim, is marked `told`: the line is not working. The count raises
  the claim's uncertainty, shows on its card, and is shown to the gardener
  (`said_again_after_told`), which is asked to draft clearer words or a wider
  scope as a resolution. The session's latest record is read when the message
  is, some minutes after it was typed, so a session given the claim in between
  is counted too.

**The seed.** A load tells agents nothing. Every claim comes in held, whatever
the seed says of it, and is told to an agent only after the user affirms it, which
also raises it to `owner`. What the seed found consistent, resting on words he
typed, is marked `trusted`: that only ranks it earlier in the queue. Everything
else is `unscreened`, like a model's wording. A second load is refused as a
first load; later seeds bring proposals only. Because nothing goes live, the
page loads it in one step and says how many claims are waiting. The label "typed
by the user" on a seed quote is the seed file's own say-so; nothing checks it
against a transcript, so whoever can write `data/claims-seed` before the load
can plant a quote under a held claim. That is the same trust helm places in its
data directory everywhere.

**Next.** The page opens on the queue and works through it in rounds of five,
one card at a time: a strip says where he is ("2 of 5", a dot per card, how many
wait after the round), with ← and "Skip →" to move within the round. Deciding a
card shows the next; a finished round says how many more wait and offers the
next five, so he can stop after any round. A card an agent replaces while he is
on it (his note drafted a resolution, which now decides the claim) keeps its
place in the round. An affirm card shows the claim, his quotes, anything it
clashes with and the gardener's sentence if it gave one, with one primary yes
(tell agents, or keep as outward, whichever the word list pre-selects) and "No";
the other kind, "Edit the words" and "Not a claim" sit on a quiet row under
them. A resolution card shows each claim as it is and what it would become, in
boxes he can edit, and one Apply. One that only drops proposals nobody affirmed
and no agent is told is a short "Drop this proposal?" card instead: "Drop it",
"Keep it", and the "Not a claim" row, which sets the item aside (and so closes
the card) rather than dropping it. A question whose answers say what they do
shows each answer the same way. The header carries the queue's count, which
opens this tab; it is not drawn when nothing waits. `docs/claims-ux-audit.md`
has the audit behind this, and what is still to do.

**Saying more.** Every claim, question and resolution card has a box. What he
types is a context note (his words, kept whether or not anyone answers). With
agents on, it is also put to one fresh call on the gardener's model (`reply` in
`engine.ts`), shown that claim, the claims nearest it and the thread so far,
which answers with a short reply and, when his words change what a claim should
say, a drafted resolution. He locks that in by applying it, and the note that
prompted it is then kept as a quote under the changed claim. The reply is an
agent's words: it is stored apart from notes and quotes, shown marked as such,
and never handed to the gardener. What it drafts or sets aside is stored as by
`reply` (`REPLY_AGENT` in `policy.ts`), not the gardener, and the page labels it
"a model, from your note"; rows stored as the gardener's before that are
relabelled when the store opens.

When his note says the claim is not a claim at all (the commonest: "this was a
feature I wanted built"), the answer carries a class and no draft. For a
proposal nobody affirmed and no agent is told it takes effect at once
(`#classFromReply`, under `#mayClass`): the item is set aside, and under his
note helm says so in its own words, with "Undo: it is a claim after all" beside
them. The reply's text is the agent's and is not trusted to say what happened;
the `outcome` on the reply is. The card stays in its place on Next, as a short
"Not a claim, from what you said" card, until he carries on, so nothing happens
behind him. Undo is the `reclaim` press, also on the Not a claim tab; after it
the item counts as sorted by him and no agent sets it aside again. For a claim
he affirmed, or one agents are told, the same reading is a suggestion card. The
reply agent does not draft a resolution whose only change is to withdraw
proposals nobody affirmed and no agent is told: its prompt says so, and
`readSay` drops such an alternative if it comes anyway, the reply then saying
that "No" on the card drops it. Withdrawing a proposal is his No; no agent
retracts anything. A claims session still answers once and takes no further
prompt, so each turn is a new call given the thread. Bounded by
`maxSayRunsPerDay`; past it, or with agents off, the note is kept and the box
says so.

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

**Which instructions a session was told.** A session's agent is given the
instructions in its system prompt, worked out again at each start and resume of
its process; a process that runs on keeps what it started with. Each start and
resume is recorded in the session's log as a `helm.instructions` event
(`ToldEvent` in `told.ts`): `how` (`start` or `resume`), `revision` (a digest of
the whole text given), the claim ids, and the lines left out for a hand-written
file (below). A session no claim has ever reached has no such event, which says
it was told none.

When the text that reaches a running session changes, helm gives it a note just
before its next input: on helm's channel (origin `system`, never `human`), quiet
(it starts no turn and is read with the input), saying the lines changed, giving
the new section whole, and saying they grant nothing. It is not a `helm.prompt`,
is never read for steers and spends no bus budget. The log records it as
`how: "note"`. A provider that takes no quiet input (Codex and Antigravity
today) cannot be told mid-run: the log says so once for each revision it waits
for (`how: "kept"`, with that revision in `pending`), and its next start gives
it the new text. A note that does not get through for any other reason is tried
again before each later input; `pending` never stops a later try. Calls helm
makes for claims are given no claims and get neither. Only the change notes show
in the transcript; the start records are there for the record.

This default is provisional; the user has not decided how a running session learns
of a change. Restarting the process would cut off a running turn, which is not
helm's to do. Saying nothing until the next start could leave a busy session
days behind. A note sent at the next input changes nothing until the agent is
next asked something, and then reaches it with that input.

**What a hand-written file already says.** When it works out a session's lines,
helm reads the hand-written files the session's provider surely loads for its
directory, and leaves out a claim line one of them already says. helm only reads
these files and never writes to them (rule 5).

- **Claude:** `CLAUDE.md`, `.claude/CLAUDE.md` and `CLAUDE.local.md` in the
  working directory and every directory above it.
- **Codex:** one file per directory, `AGENTS.override.md` or else `AGENTS.md`,
  from the repository's top (the nearest directory with `.git`) down to the
  working directory, and no more than 32 KiB of them all together. Both are
  Codex's own rules, as the strings of codex-cli 0.163.0 show
  (`project_doc_max_bytes = 32768`, "project doc exceeds remaining budget;
  truncating"). A larger or smaller limit set in `~/.codex/config.toml` is not
  seen, since that file is in a login directory.
- **Antigravity:** `GEMINI.md` and `AGENTS.md` in the working directory only.
  Its binary names both as rule files but not where it looks for them, so only
  what it surely loads is read.
- **Not read:** anything inside a provider's login directory, such as the user's
  global `~/.claude/CLAUDE.md`. Rule 1 of `CLAUDE.md` is that helm reads nothing
  in a profile but a session's transcript, and the user has not said this file may
  be read. So helm does not even look at a path inside one, under any spelling
  or case. The working directory is resolved to its real path one step at a
  time, each step checked before it is looked at, and a directory linked into a
  login directory is not walked at all. A file whose link leads into one is
  skipped the same way. A line only the global file says is still given.
  Provisional. Files in subdirectories below the working directory are not read
  either: a provider loads them only once the agent works there, and dropping a
  line for one would lose it everywhere else. `@path` imports are not followed.
- **How "already says" is matched (provisional, and strict on purpose):** in
  code, not by a model. A model call costs quota, and the claims agents are off
  by default. A line is left out only when one top-level sentence or list item
  of a file is the same text. Case, runs of whitespace, one final period and a
  trailing claim id are set aside, and nothing else: markup, signs and symbols
  must match too (`C++` is not `C`, `-1` is not `1`). A file's line never counts
  when it is nested, struck through, in a code block or an HTML comment, or
  anywhere after a line that could narrow it in the same section. Such a line is
  a heading (`#` or underlined), a bold line, or a line ending in a colon, with
  a negation or condition word in it ("## Don't", "**Don't:**", "When
  releasing:"). When unsure, nothing is dropped: a miss only repeats something
  the agent already has, while a wrong drop loses a steer for that directory.
- **Where it shows:** each line left out is noted per provider and directory
  under "Left out where a hand-written file already says it" in
  `data/claims/instructions.md` (that section is not given to agents), on the
  Instructions tab, and in the session's `helm.instructions` event.

**The gardener.** Propose-only, an ordinary helm session on the gardener model
(Opus). It runs a while after the claims change (`gardenerDelayMinutes`) and on
a sweep when nothing has (`gardenerSweepHours`), and is bounded by
`maxGardenerRunsPerDay` and `maxGardenerTokensPerDay`. Every affirm, apply,
answer and note marks the record changed, so it looks again.

It is shown at most `gardenerBatchClaims` claims, chosen so that the pairs that
matter are in front of it (`gardenerBatch`): the newest proposals first, then
the most in doubt until half the seats are filled, then for each claim seated
the claims it most resembles or is linked to, active or held (`affinity`: an
existing link, the same kind, scopes that meet, shared words). The prompt lists
those pairs. From that it may draft **resolutions** where claims cannot all be
followed as written; say which held claims to **affirm** next and why; and
suggest links, merges, scopes, loads and questions as before. Every item is
checked against the claims it was shown (`readSuggestions`, `readResolution`):
an alternative that names a claim outside its resolution, an unknown effect,
words longer than a claim may be, or a new claim already on record is dropped
whole, since half a set of changes is not the coherent record it was drafted to
be. Nothing is stored for a set of claims that already has an open resolution or
an open question, or that he dismissed while the claims are unchanged. It adds
no question beyond `maxOpenQuestions`. The Gardener tab has the switch, "last
ran / next run / spent", and a "Look now" button. Its call goes through one
function (`CallAgent` in `engine.ts`).

Each pass is a helm session in view: "Claims gardener", top level, pinned in the
sidebar beside the orchestrator. The human can read it, stop it and archive it;
stopping or archiving it ends the run as `stopped` (counted against the day's
budget like any run), and whatever it says after that is not read. It takes no
messages: what the human types to it is refused and pointed at the Claims page,
so nothing typed there can turn into a steer read back from its own output. The
page offers no way to change its account, model, mode or directory, and the
server refuses each. It is still a `claims` session in every other respect: no
tools, settings or MCP servers, every permission request refused, its own model
and budget, and no place under the bus's limits (`occupies` in `bus.ts`).

Each pass is a fresh session, and the previous pass (a claims session titled
"Claims gardener") goes to the archive as the next starts, so one gardener is in
view. A fresh session reads the claims as they stand and not its own earlier
answers, which are unconfirmed suggestions and should not compound; it keeps
each pass's tokens within what the budget estimates; and it needs no resume
through the vendor binary. Archived passes are reached from the run list on the
Claims page, as the extractor's and the writer's are (those are archived from
the start). It is not a bus participant: it has no tools to use the bus with,
and its answer goes back to the engine, not to another agent, so a bus parent
would only add a report nobody should act on.

The seed's questions came with answers that are words only: nothing says what
each would do to a claim. The gardener is shown up to 12 such open questions
whose claims are all in its batch, and may say what each answer means for each
claim, drafting the narrower words where an answer keeps a claim only in part.
That is stored on the option (`effectsBy: "gardener"`) and does one thing: it
fills in the card, so the answer is one press that he can still change first. So
the seed's questions get filled in over several passes, and with `agents` off
they are not filled in at all and are settled by hand. A claim withdrawn or
replaced can be brought back from the Gone tab; it comes back held.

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
`unscreened` until he endorses them, and a model's draft is endorsed only by his
apply on the card that showed it.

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
- Nobody has reviewed the seed. It no longer matters for what agents are told:
  each claim is read on its card before it is affirmed.
- The agents' prompts (the extractor's and the gardener's, both rewritten for
  classes and repeats, and the reply prompt, rewritten again so it may class the
  claim a note is about) have only been run against the tests' canned answers,
  never a live model. The checks on their answers are what is verified. How well
  a model sorts nudges from feature requests, and whether it puts a repeat under
  the claim it repeats, is not known.
- Whether a repeat lands under a pending proposal is the extractor's reading.
  Code only catches the same statement word for word. A miss makes a second
  proposal, which the gardener is shown beside the first and can suggest
  merging.
- The extractor is shown at most 200 claims. Past that the lowest-load waiting
  claims are not shown, and a repeat of one would be proposed again.
- The host cannot tell words the user changed on a card from words the page
  invented: both arrive as his edit. It does check that only claims and effects
  the stored draft names are touched. The rest is the Permissions debt.
- An applied resolution cannot be taken back in one press, as an answer can.

**Not built.** Each is a design, not code, and none has a stub that pretends.

- **A reviewer that flags an agent acting against a claim.** A read-only pass
  over a session's log that reports to the user. It must never interrupt a session
  or answer a card, and its report is agent output, so it is evidence of
  nothing.
- **Periodic re-mining** of transcripts from outside helm. A later seed load
  brings proposals only, so a re-mine is a new `claims.json` and one more load.
- **Holding outward acts for the tap**, so an outward claim can be told. The
  design is under "An outward claim and the tap".
- **Integrity decay with age.** The score counts an old confirmation as a little
  uncertainty; nothing demotes a claim.
