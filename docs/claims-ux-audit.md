# Claims: a UX audit

2026-12-16. Asked for after a card like this one:

> **Drafted from what you said** · _drafted by the gardener, a model_: the quote
> describes a feature, not a standing instruction.\
> **you**: Why is this here as a claim? This was a feature I wanted the
> orchestrator to build?\
> **an agent's reply**: …you're right… I drafted a withdrawal; it's still
> waiting and not active, so nothing is affected until you apply it.\
> [Say what should be different] ~~I want comprehensive keyboard shortcuts…~~
> _proposed, told to no agent_ … **Is withdrawn.**\
> Nothing changes until you press Apply, and then all of it does at once. The
> words in the boxes become your claims… **[Apply] Dismiss**

The user read it as "yup, I goofed, press Apply and I'll take it out of the
queue", and asked why it is in the queue at all, and what they are supposed to
do. They also asked for pacing: the prepared claims should come a few at a time,
with a way to page to the next one, so they can work through the whole list
slowly.

How this was checked: a second helm on a temporary data directory, seeded
through the real `ClaimsEngine` with canned agent answers (a seed load, six
typed steers, the screenshot's note and reply, a gardener run), walked in a
headless Chrome. Every problem below was seen there unless it says otherwise.

## What a person has to do on the page today

Open Claims. Above the queue: an "add a claim" box with a scope field and a
three-way select, then eleven tabs (Next, Questions, Hotspots, Proposed, Held,
Active, Unsettled, Set aside, Gone, Gardener, Instructions), then a paragraph
about Next. Then five cards stacked, each a full decision with up to ten
controls, and "4 more after these".

An affirm card carries: two "Yes" buttons (teach agents, just record it), an ⓘ,
"Tweak the words", "No", a "Not a claim:" row with two more, a note box with its
own button, "Why this is here" and "Later". A resolution card carries the
drafter's reason, the thread, a note box, one row per claim with its quotes, an
effect line, perhaps text boxes and selects, a paragraph on what Apply does, and
Apply and Dismiss.

## Problems

Ordered by how much each costs the person.

### 1. A proposal that is wrong still asks to be applied

The screenshot's claim was a model's wording that nobody had affirmed and no
agent was told. Taking it out changes nothing anyone is told. Yet the agent's
reply drafts a **resolution** that withdraws it. A resolution is helm's heaviest
card, built for reshaping claims that are live. So a "you're right, my mistake"
reads as a new chore, with Apply as the primary button and a paragraph about
boxes that are not there.

And Apply is the wrong outcome as well as the wrong weight. The user said "this
was a feature I wanted built", which is exactly a **set aside: feature
request**. Withdrawing marks it _retracted_ and files it under **Gone**, where
the "Send it to be built" press is never offered. Seen in the test helm: Apply →
Gone, `retracted`.

**Fix.** For a claim nobody affirmed and no agent is told, a note saying it is
not a claim should take it out at once, as the right kind:

- _Server (phase 2):_ the reply agent may answer with a `class` for the claim it
  is about, as the gardener already may. Under the same `#mayClass` rule (not
  `owner`, not active, not sorted by them) it takes effect at once: the item is
  set aside, the reply says so, and the card is gone from Next. For a claim he
  has affirmed it stays a suggestion card. This is the rule PR #14 already
  wrote, extended from the gardener to the reply. No new trust.
- _Server (phase 2):_ the reply agent no longer drafts a withdraw-only
  resolution of untold, unaffirmed claims. Withdrawing a proposal is "No" on its
  card, which they can press themselves.
- _Page (phase 1, now):_ until then, a resolution whose only change is to
  withdraw claims nobody affirmed and no agent is told is drawn as a small "Drop
  this proposal?" card. It has the claim struck through, the thread, and one row
  of answers: **Drop it**, **Not a claim: a feature request / enforce it
  mechanically** (which sets the claim aside and closes the card), and **Keep
  it**. No boxes, no Apply paragraph.

### 2. The queue is a wall, not a queue

Five full cards at once, each with its own decision, read as a form to fill in,
not a next thing to do. "Later" hides a card until reload, with no way back to
it except "Bring back the N set aside". Nothing says how far through they are.

**Fix (phase 1).** Next shows **one card at a time**, in **rounds of five**:

- A strip above the card: `2 of 5 · 14 more waiting`, with ← and → to move
  within the round. → is "skip for now". The card comes back later in the round.
- Deciding a card moves to the next one in the round.
- When the round is done: "That's five. 14 more are waiting." **[Next five]**. A
  round stops by itself. They can leave after any round with nothing half-done.
- A card the reply agent replaces (a note on an affirm card that drafts a
  resolution) takes the old card's place in the round, so the conversation does
  not jump away.

That is the "dribble in, page through, do the next one" they asked for. It is
pure page state, so the server ranking stays as it is.

### 3. Each card has many decisions, and no obvious one

The affirm card has two buttons that both start "Yes", and they ask a question
they have not been asked: "teach agents" or "just record it". Which one is
primary comes from a word list. In the test helm "Run the tests without asking
first" was flagged _may be record-only_ and "Yes, just record it" became the
primary button, so the plain yes was the less likely press. Then come Tweak, No,
two "Not a claim" buttons, a note box, "Why" and "Later".

**Fix (phase 1).** One primary press per card, and everything else quieter:

- Affirm: **[Yes, teach agents]** (or **[Yes, just record it]** when the claim
  is flagged) and **No** on the first row. The other kind, **Edit the words**
  and **Not a claim: feature / mechanism** go on one quiet row under it.
- Resolution with boxes: **Apply** and **Dismiss** stay. The paragraph shrinks
  to one line, "Applies all at once, with the words as they stand in the boxes",
  and shows only when there are boxes.

Phase 2 (server): narrow `looksOutward` so a common verb ("run", "go ahead")
does not flag a claim as outward on its own. Today it flips the primary button.

### 4. Who said what is mislabelled

A resolution drafted by the reply agent, in answer to their note, is labelled
"drafted by the gardener, a model": `reply()` stores it with `GARDENER` as its
author. They never asked the gardener anything.

**Fix (phase 1).** A resolution with `about` set is labelled "drafted by a
model, from your note". Phase 2 could give replies their own `by`.

### 5. Words that make them decode the system

One flow uses: proposed, held, held: just recorded, unsettled, active, told,
standing, set aside, gone, retracted, withdrawn, dismissed, later, reach,
inward/outward, teach/record, unscreened/trusted/owner (as chips: "worded by a
model", "from earlier transcripts"), load, uncertainty. Several of these are the
same state seen from two places. "Proposed, told to no agent" and "held, told to
no agent" differ only in who worded it.

**Fix (phase 2, page).** Four words on cards, matching four places:

| Word on a card                      | Means                                        | Today's tabs              |
| ----------------------------------- | -------------------------------------------- | ------------------------- |
| **Waiting for you**                 | not told to agents yet; a card will ask      | Proposed, Held, Unsettled |
| **Told to agents**                  | in the instructions                          | Active                    |
| **On record only**                  | yours, kept, told to no agent (outward acts) | Held (outward)            |
| **Not a claim**                     | a feature request or a mechanism, kept       | Set aside                 |
| _(gone; in the archive, not a tab)_ | turned down or replaced                      | Gone                      |

The tab row becomes Next, Told, Waiting, Not a claim, and a "More" menu for
Questions, Hotspots, Gardener, Instructions and Gone. "Withdraw" and "Drop" are
one word: **Drop**.

### 6. The page leads with the wrong thing

The add-a-claim form, with a scope field and a three-way select, sits above the
queue on every tab. On Next it pushes the card down and invites typing before
deciding. Most claims come from what they type into sessions anyway.

**Fix (phase 2, page).** The form is a "+ Add a claim" button that opens it. The
paragraph about Next becomes a single line under the strip.

### 7. Small things seen on the walk

- The agent turn shown above a quote ("the agent had said …") keeps the
  template's indentation, because `.agent-turn` is `pre-wrap` over the whole
  element. That leaves a blank band above every quote of a model-worded claim.
  **Fixed in phase 1.**
- "Why this is here" lists rank arithmetic ("+3: a drafted way to settle claims
  that pull apart"). It is useful when debugging and noise otherwise. Phase 2:
  keep it, drop the numbers.
- The note box's placeholder grows "(kept as your note; no agent is on to
  answer)" on every card when agents are off. Say it once, on the strip.

## Plan

**Phase 1: the page only, now.** `src/client/claims-view.ts` and `styles.css`.
No server, protocol or stored-data change; no rule changes.

1. Next: one card at a time, rounds of five, ←/→, a round-done screen; a card
   replaced by a drafted resolution keeps its place.
2. A withdraw-only resolution of untold, unaffirmed claims is a "Drop this
   proposal?" card with Drop / Not a claim / Keep.
3. Affirm card: one primary yes and No; the rest on one quiet row.
4. A resolution drafted from their note is labelled so; the Apply paragraph
   shrinks to one line, shown only with boxes.
5. The agent-turn whitespace fix.

**Phase 2: with the claims owner (server). Done.** The user decided question 1
below: yes, the agent sets the proposal aside on its own, with Undo.

1. The reply agent may class the claim it is about. Under `#mayClass` that sets
   the claim aside at once. It no longer drafts withdraw-only resolutions for
   untold proposals.
2. Replies get their own author.
3. `looksOutward` stops flagging on common verbs alone.

What was built, where it differs from the lines above: a reply's class takes
effect for the one claim the note is about, and the card stays on Next as "Set
aside from what you said", with helm's own sentence and **Undo** under their
note, until they carry on. A withdraw-only draft that comes anyway is dropped,
and helm says "No" on the card drops it. Replies are stored as by `reply`. The
word list was narrowed, each claim not yet decided had its mark worked out again
once, and the extractor's own "outward" was narrowed to match. The wide list is
kept only to guard what the writer may draft. See `docs/claims.md`, "Saying
more".

**Phase 3: vocabulary and layout (page). Done.**

1. The four words and the tab row with More.
2. The add form behind a button.
3. Keyboard on Next, Gmail-style: `j`/`k` move, `y` yes, `n` no, `x` not a
   claim, `c` comment. These go through `shortcuts.ts`, so they show in the
   shortcut sheet.

What was built, where it differs from the lines above:

- The tab row is **Next, Told, Waiting, Not a claim**, and **More** holds On
  record only, Questions, Hotspots, Gone, Gardener and Instructions. A place
  under More shows its name on the More button while it is open. Waiting is
  Proposed, Held (not outward) and Unsettled together.
- Every claim card carries one word for where it stands: _told to agents_,
  _waiting for you_, _on record only_, _not a claim_ or _gone_; its title says
  the finer state for whoever asks. The `held` and status chips and "from
  earlier transcripts" are gone; "worded by a model" stays, as it says whose
  sentence it is. Withdraw is **Drop**, Hold is **Stop telling agents**. The
  phase 2 card reads "Not a claim, from what you said".
- The header counts the places: "3 told to agents · 9 waiting for you · …".
- "+ Add a claim" at the end of the tab row opens the form; a locked assumption
  sent to Claims opens it too.
- Next's paragraph is one line under the strip, and says once when no agent is
  on to answer notes (the note box no longer does, on every card).
- Keys: `n` and `c` are the page's (next session for you, new session), so No is
  `x`, as `keyboard-shortcuts.md` already planned, and the note box is `r`. `j`
  skips (and starts the next five at a round's end), `k` goes back, `y` is the
  card's main answer. "Not a claim" has no key: it is two buttons, and a press
  away. See `keyboard-shortcuts.md`, "As built for Claims".

## For the user to decide

1. **Phase 2.1.** May an agent's reading of your note set aside a proposal you
   never affirmed and no agent is told, with no press? This is the rule the
   gardener already has since PR #14. The alternative is a one-press "Not a
   claim" card, which phase 1 gives you already.
2. **Phase 3.1.** Four words and four tabs, with the rest under "More"?
3. **Round size.** Five per round, or another number?
