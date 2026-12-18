# The sidebar's listing model

Status: approved. Steps 1 and 2 are built; step 3 is built for unread answers.

## The problem

The sidebar mixes two kinds of list and treats them the same.

- **Todo lists.** Needs you (and, by the same logic, answers waiting to be read)
  is a list of things for the user to do, one per decision. Its worth is that it
  can be read at a glance: short, flat, and each line says what to do.
- **The tree.** Projects, then root sessions, then the sessions and sub-agents
  each one started. Its worth is being the map: where everything is and how it
  hangs together.

Until now a session that needed the user was moved out of the tree into Needs
you as a full tree row: its subtree, its "N done" fold, its sub-agent dots and
its chevron came too. One session waiting on one question could fill the screen
and push everything else below the fold. The same thing happens more quietly in
the tree: one root with a busy family unfolded outweighs ten quiet ones.

## The design: an attention lane over a quiet tree

### 1. The attention lane: items, transcluded (built)

Needs you is a list of items, not a section of the tree. Each item is exactly
the session that needs the user, wherever it is in the tree, as one or two
lines:

- its title;
- what it needs ("answer a question", "approve pitch"), plus "· in _parent_"
  when it is a sub-session: the nearest session above it that is not archived.
  The parent, not the root, because the root is the orchestrator for nearly
  every sub-session, so naming it told the user nothing; the whole path is in
  the item's tooltip and in the family strip on the session's overview. The need
  gives way to the parent, not the other way: a long question is cut short so
  "in _parent_" stays readable;
- its count of held acts, and the "⋯" menu (Not now parks it).

Never its subtree, its folds, its sub-agent dots or a chevron. Clicking opens
that session. The session stays in its own place in the tree as well: Needs you
transcludes it; it does not move it. One row per decision still holds, because
what counts as needing the user (`waitsOnYou`, the grace period, a proposal and
its question being one item) has not changed, only how an item is drawn.

Later, the same lane can carry other todo-like items in the same shape: a report
or answer not yet read (for question sessions), a red CI card, an update to
accept. Each is a line that says what to do and links to where to do it. None of
them brings its context along.

### 2. The tree: roots, folded by default, one-line summaries (built)

- Projects (or states, or flat, as the rail view chooses) hold root sessions.
- A root's children are folded by default, as now. The folded row says what is
  under it in one line, as it does now ("3 sub-agents · 1 needs you · 2
  running"), and its dots.
- Unfolding is a per-tab choice, not kept for long: a row folds again a day
  after it was last opened (`UNFOLD_MS` in `src/client/subagents.ts`), so the
  tree drifts back to quiet instead of accumulating open branches.
- "N done" folds stay as they are.
- Archiving a session never hides another. A live session whose parent is
  archived is listed under the nearest live session above it, or as a root whose
  row says "from _the archived parent_". (An archived orchestrator's live
  sessions are adopted by the next orchestrator, so they are its children.)

### 3. How a sub-session surfaces

A sub-session is shown above its fold in only two cases:

- **It needs the user.** Then it is an item in the attention lane. The tree does
  not need to unfold to show it: the root's summary line already says "1 needs
  you", and the item names its parent.
- **It runs something heavy.** The Running panel lists it, and the root's
  summary line says so. It does not get a row of its own in the tree.

Otherwise a sub-session is reached by unfolding its root, by the switcher (⌘K),
or from its parent's overview.

### 4. Session kinds

The kinds (code, notes, question; question is still a pitch with the user, not
built) change what an item says, not where it goes:

- a **code** session's item reads as now (a question, a pitch, a held act);
- a **notes** session keeps its notes mark in both lane and tree;
- a **question** session, if built, would put its answer in the lane as an item
  to read ("answer ready"), and in the tree it would sit folded like any root,
  or in a Questions group of its own if the rail groups by kind.

The listing model does not depend on which kinds exist: a kind decides the words
of an item and perhaps its group, never whether its family unfolds.

## Why it is well layered

- **What needs the user** is decided once, by the host and `waitsOnYou`, as
  before. **How it is shown** is the sidebar's alone. The fix touched only how
  an item is drawn.
- **The lane** draws items; **the tree** draws structure. Neither draws the
  other: the lane never renders a subtree, and the tree never promotes a
  descendant out of its fold. A new kind of item (an unread answer, a red CI)
  joins the lane by being an item, without touching the tree.
- Keyboard navigation reads row ids once each, first seen, so a session in both
  places is one stop.

## Why it will not be regretted in six months

- The lane stays as short as the number of decisions waiting, however large the
  families behind them grow: more sub-agents make the tree's summary lines
  longer, not the todo list.
- Transclusion, not moving, means a session never jumps out of its place in the
  tree when it starts or stops needing the user: the map stays still and only
  the lane changes.
- It is a convention (items are lines, the tree folds) rather than a mechanism,
  so new surfaces follow it without new code paths.

## Steps

1. Needs you lists items, transcluded (done).
2. The tree forgets unfolds after a day (done).
3. The lane takes other todo items in the item shape. Answers are in: an answer
   the user asked to be told of is one quiet "answer ready" line in Needs you
   until they acknowledge it (`docs/overview.md` item 7), and a question
   session's unread answer is listed under Answers until opened. Red CI and
   updates, if the user wants them there.
