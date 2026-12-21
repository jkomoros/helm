# Usage row: say when a refusing window lifts

## Why

A usage row is read by the all-models week, so the time beside its bar is the
week's reset. When a narrower window refuses, the user wants the other time:
when this account works again. For an account-wide refusal, #32 already put it
in that slot ("blocked · lifts 12:02p"). One case is still left out: the
top-model window (Weekly Fable ✦). Hit it and the account still works, just not
on Fable, so `blockedUntil()` rightly does not call it blocked. The row then
shows the week's reset and a red `✦` tag; when Fable comes back appears only in
the hover. Someone picking an account for a Fable session can't see it.

## What the row shows today (main at 5f7c103c)

| State                | Reset slot (`#resetGlance` etc.) | Tag    | Lift time      |
| -------------------- | -------------------------------- | ------ | -------------- |
| Normal               | `Wed 6a` (week), amber when soon | none   | n/a            |
| 5-hour refusing      | red `blocked · lifts 7:42a`      | red 5h | shown (#32)    |
| Week refusing        | red `blocked · lifts Wed 6a`     | none   | shown (#32)    |
| Top-model ✦ refusing | `Wed 6a` (week)                  | red ✦  | **hover only** |

The expanded detail lists every window with its own reset, so the gap is the
folded rows and the narrow rail. The one-line compact summary has no per-row
time at all, so it is left as it is.

## Options

Row anatomy: `name  [reset slot]  [bar]  pct[tag]`. Rail rows are ~200px wide.

1. **Lift time beside the tag.** Keep the week's reset in its slot; the tag
   becomes `✦ 9p`, small and red.
   ```
   alice    Wed 6a  ▕██████▏    62%✦ 9p
   ```
   Both times show. But the `usage-pct` column is fixed width, so it grows and
   the bar shrinks on every row. On the rail it clips.

2. **Lift time in the reset slot, scoped (recommended).** While ✦ refuses, the
   slot reads `✦ back 9p` in the alert colour, just as `blocked · lifts` does
   for the account. The week's reset stays in the hover, which lists every
   window's reset.
   ```
   alice    ✦ back 9p  ▕██████▏  62%✦
   work     Wed 6a     ▕███▏     31%
   ```
   No new column, and one rule for the slot: _the next time this row changes_.
   "back", not "blocked", says the account is not blocked. The week is not
   refusing, so its reset is the less useful of the two times.

3. **Pill under the row**, like `#spareOffer`: `✦ Fable back at 9p`. The
   clearest, but it costs a line per row in a panel that is already tall. Spare
   offers and the resume queue already use that space.

## Recommendation

Option 2. It extends the precedent #32 set: the reset slot shows what lifts
next, in the alert colour, and the bar and tag stay as they are. Order of
precedence in the slot: account blocked > ✦ refusing > 5h at risk > week reset.

## Size

Small, page only, about 30 lines and one test. Checked against main at 5f7c103c
(2026-12-21): the usage rows have since moved out of `app.ts` into
`src/client/limits-view.ts` (#151), and `blockedUntil` in `src/shared/usage.ts`
already takes a `topTier` flag that counts the ✦ window, so no new shared helper
is needed.

- `src/client/limits-view.ts`: `profileScopeBlocked(ctx, profile)`, which is
  `blockedUntil(limits, now, true)` when `profileBlocked()` is null; a
  `scopeGlance()` beside `blockedGlance()` rendering
  `<span class="usage-when blocked">✦ back 9p</span>`; one more branch in the
  row's reset-slot ternary, between the blocked and the risk branches; and a
  `scopeTitle()` first hover line ("Fable ✦ refusing until …; other models
  work"), beside `blockedTitle()`.
- `src/shared/usage.ts`: nothing new. A unit test in `test/usage_test.ts` that
  `blockedUntil` with `topTier` returns the ✦ reset while the plain call returns
  null.
- `styles.css`: nothing new; `.usage-when.blocked` is reused.

No host change: the limits already carry the ✦ window's status and reset.

## Where this stands

Pitched at #130, approved by the user on 2026-12-21, and built in #243 as option
2: `profileScopeBlocked`, `scopeGlance` and `scopeTitle` in
`src/client/limits-view.ts`, with a `blockedUntil` test.
