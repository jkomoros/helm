# Quick pass

## Why

The user has five minutes. They open helm to clear a couple of asks, and the
asks keep coming: each answer starts another exchange, and new ones land while
they work. Twenty minutes later they are still in it. A quick pass sets the
edges before they start: a timer, one answer per session, and a list that does
not grow.

It is not a lock. Every way out is a deliberate click, never a wall.

## How it works

- **Start.** "Quick pass…" in the header's ⋯, or `⇧Q`. The dialog picks a length
  (5, 10, 15 or 25 minutes, or another; 5 by default) and two toggles, both on
  by default:
  - **One answer each.** Once the user answers a session (a message, an approve
    or push back, a held act, a panel, a hand-off, a dismissed archive request),
    that session is done for the pass. Its row in Needs you says "Answered this
    pass", dimmed, and `n` skips it; on its page the cards and the composer are
    greyed and inert. The page refuses an answering command to it wherever it
    comes from (`#command` in `app.ts`), so a key or an Overview button cannot
    slip past. A push back's decision, sent after its message, is the same
    answer and goes through.
  - **Freeze Needs you.** Needs you lists only the sessions it listed at the
    start. Any other that comes to need the user is held back: counted in one
    muted line ("3 new, after this pass"), left out of the tab's count, and
    silent (no chime from it at all while the pass runs). Spare-quota offers and
    red CI are not frozen.
- **While on.** A strip under the header counts down
  (`Quick pass 3:41 · 2 of
  5 answered · End`). It is an element of its own, so
  only it redraws each second. End asks "End the pass?" first.
- **Time's up.** The page is dimmed and inert, and takes no keys. A card says
  "Time's up" with the tally ("You answered 4 of 7. 3 new came in while you were
  on it."). Done ends the pass. Keep going asks "Sure? +5 minutes" before it
  adds them.

The tally's whole is every session the pass's Needs you listed; its answered
count is those of them answered. Answers count with One answer each off too.

## State

The pass lives in the page, in `localStorage` (`helm.quick-pass`), so it
survives a reload on that device and is shared by its tabs; a reload with time
up shows the card again. The host never hears of it: agents carry on as usual,
and only the user's view is held back, so ending a pass leaves nothing stuck.

The rules are pure functions in `src/client/quick-pass.ts`
(`test/quick_pass_test.ts`); the dialog, strip and card are in
`src/client/quick-pass-view.ts`. `scripts/quick-pass-check.ts` drives them in
headless Chrome on a throwaway helm.
