# Asks that carry their own context

## Why

The user runs many sessions, and reads what each asks cold: as a card under
Needs you, often hours after the conversation that led to it. An ask used to be
the last sentence of the agent's last message and nothing more. So a card could
read "Do you approve option 2 on those two conditions?" with no word of what
option 2 was, what the alternatives were, or what was being decided. Three
things made that common:

- **An ask was a sentence, not a thing.** helm took the closing question of the
  newest message. Whatever it leaned on ("option 2", "as described") was in some
  earlier message the card did not show.
- **An ask lived only in the newest message.** To stay in Needs you, an agent
  restated it at the end of every later report ("Still open: …"), each time with
  less around it. In one month of one user's sessions a third of all asks by
  last words repeated an earlier one.
- **Any reply ended it.** A follow-up question and an answer were the same
  event, so asking "what are the downsides?" took the ask down, and the next one
  was a terser tail.

Revisit this if agents stop asking in prose at all (the gate and the prose card
could then go), or if the gate's extra turns cost more than they save.

## A decision is a card

`ask_decision` puts a decision to the user as a card with its own brief:

| Field      |                                                                |
| ---------- | -------------------------------------------------------------- |
| `id`       | The agent's name for it. Asked again, it replaces its card.    |
| `decision` | One line that stands alone.                                    |
| `why`      | The problem, why it is the user's, why now. Required.          |
| `options`  | 2 to 4, each a `label` and what it `means`; one `recommended`. |
| `more`     | Longer background, behind "more".                              |
| `link`     | What it is about.                                              |
| `withdraw` | With `id` alone: takes the card back, with a line on why.      |

It is the Approve card's machinery (`ApprovalAsk` with `options`): cards stack,
and a card stands through later turns until the user chooses, says Done, or the
agent takes it back. What differs:

- **A choice answers it.** The agent gets the user's words "Decided:
  <decision> → <label>".
- **Words from its box are discussion.** The card stands, and the agent is told
  so: it answers, and amends the card by its `id` if the decision changed. The
  card the user comes back to is always the whole brief.
- **A brief that cannot be read cold is refused**: no `why`, or an option
  without what it means. Words that lean on something the card does not carry
  ("option 2", "as described") are pointed out in the tool's reply, not refused:
  the required fields do the work, not a list of phrases.
- **A sub-agent's decision goes to its parent first**, as its questions do. The
  tool refuses it and says to put it in the report.

A pitch, plan or question that comes after a standing card waits beside it, not
behind it. The words that close the turn that raised a card are about that card,
and are not read as a second question.

## While the agent answers the user

An ask stands across the user's replies, but it does not wait on them while the
agent works on one. From the user's newest message until the agent ends a turn
that answers it (working, queued, or held by a drain or the usage limit), a
pitch, plan, decision card or question it asked before that message counts in no
Needs you: not the list, the tab's count, the dashboard or the indicator. The
session's own page still shows the card, and the user can still answer it there.
When the turn ends, what still stands counts again, amended or not. A turn that
ends in error, or a session that errors, gives it back at once.

What the agent asks after the message counts at once. So do standing Approve
cards: a go on an act may be what the agent waits on to answer, and a message
about something else leaves the card standing. Held acts (an AskUserQuestion
holds the very turn that would answer), messages held for the user's yes and a
broken CI count as before.

The host derives `answering` (the user's newest message's seq) from the overview
fold's newest settled turn end; `asksOfYou` in `src/shared/attention.ts` is the
one rule, read by `waitsOnYou`, `waitingCount`, the host's Needs you list and
the indicator.

## The ask gate

Agents ask in prose far more than by tool, whatever their instructions say. So
when a session the user started ends its turn on a prose question that reads as
a decision (a choice, or yes or no: `readQuestion`), and no card stands, helm
sends it one note: put this on a card, with its brief, or ask it again worded to
stand alone. Once per question (`askKey`, so "Still open: …" is the same
question), and never for an open question ("Which bucket?"). It costs one short
turn. `bus.askGate: false` turns it off.

## What helm adds to a prose ask

A question by last words still gets its "Asks you" card, now with what helm
itself knows (`SessionRecord.asked`):

- the message that asked, so the card has its lead-in and "more" on the
  dashboard and in a quick pass, not only on the session's own page;
- when it was asked; and, for one restated in later reports, how many times and
  since when, with the message that first asked it (where it was laid out) as
  the context.

## Several at once: pages

Several things asked at once were hard to see and answer. A prose list of
separate decisions, each with its own recommendation, became a row of buttons
that read as one choice among them, so answering one seemed to reject the
others. And each decision card answered alone sent a message of its own, which a
quick pass counted as the session's one answer.

So several questions standing at once share one paged panel
(`question-pages.ts`, drawn by `question-pages-view.ts`): one question a page,
its options in full with what each means and the recommended one marked, a line
for the user's own words, "2 of 3", Back and Next, and a last page that sums up
every answer with Edit. One Send. Keys act only inside the panel: 1 to 9 pick,
the arrows go back and on, Enter on an option or the words line goes on. On a
phone a swipe goes back or on, and the buttons are full width.

- **The questions of one AskUserQuestion**: its card's own Send answers them, as
  before; one left is "Not answered".
- **Two or more standing decision cards of one session**: one card of pages. A
  tap picks; Send gives the agent one message, "Decided: <decision> → <label>"
  for each one picked, and the user's words on a page as discussion of that
  decision. The prompt names every card it answers (`approvalSeq` and
  `approvalSeqs`; the event's `answers` and `answersAlso`), so all are taken
  down at once, and a decision left open stands. Approve cards are never
  grouped: each keeps its own tap.
- **A prose ask that lists separate decisions** (`readQuestion`'s `decisions`:
  at least two items, and at least half, carry a recommendation of their own): a
  Yes and No page each, sent as one message with the question quoted, "1.
  <decision>: Yes". The ask gate, which fires on this shape, asks the agent for
  an `ask_decision` card each instead, so the pages are mostly the fallback (the
  gate off, a child, or an agent that did not listen).

Agents are told that several separate decisions are several cards, or one
AskUserQuestion with several questions, never one question with the decisions as
its options.

## Where

`#askDecision` and the guidance in `src/host/bus.ts`; the cards fold in
`src/host/folds.ts` and `src/host/attention.ts`; the gate and `#asked` in
`src/host/host.ts`; the cards in `src/client/decisions-view.ts`
(`choiceDecision`, `questionDecision`). `test/ask_decision_test.ts` and
`test/question_pages_test.ts`; `scripts/ask-decision-check.ts` drives the page
in headless Chrome on a throwaway helm, and `scripts/question-pages-check.ts`
the pages.
