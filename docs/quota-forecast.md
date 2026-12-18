# Quota forecast

The question: at the rate I am going, will every account of a provider run dry
before its weekly window resets, and if so, when and for how long?

## What the user sees

One line under the Usage head:

- `On track`, muted, when no provider is projected to run dry within a week.
- `⚠ Claude dry in 1d 13h · back Tue 2p`, amber, for the first gap of the
  provider that runs dry soonest: first how long until it runs dry, then when a
  weekly window resets and it is back. `dry now · back …` when it already is;
  just `dry in 1d 13h` when the gap outlasts the week projected. (A bare
  `Sat 3a–Tue 2p` read as "dry sometime between Saturday and Tuesday".)

Its hover, and the open panel, give each provider: how fast it is used
(`~38% of an account a day`), across how many accounts, and that it lasts or, in
full, when it runs out, how long until then, when it is back and how long it is
without
(`At that pace it runs out Saturday, Dec 19, 3:12 AM, in 1d 13h;
back when a weekly window resets Tuesday, Dec 22, 2:00 PM, ~2d 11h without
it.`).
Nothing shows until some account has a weekly rate.

## History

`limit_samples` (profile, window, utilization, resets_at, at), a table of its
own beside `profile_limits`, not the event log. `writeLimit` appends a sample
when the figure or the reset changed, or the last sample of that window is 5
minutes old; samples older than 8 days are pruned on write. Readings come only
from what helm already hears: session events and Refresh.

## Rate

Per account, of its weekly window (`seven_day`), in fraction of the window per
hour (`rate` on `ProfileLimit`, filled by `Host.limits()`):

- With 12 hours of history or more: the climb over the last 24 hours (falls,
  that is resets, count as nothing) over the hours covered. A day's span takes
  in nights, so a busy afternoon does not read as the week's pace.
- With less: the window's own average, what it used over the time since it began
  (reset less 7 days).

No smoothing beyond that. Pure, in `src/host/forecast.ts`.

## Coverage

Per provider, over its everyday accounts (not reserve, not signed out): the
demand is the sum of their rates, the user's pace wherever it lands. A short
simulation steps a week ahead in 15-minute steps; each step's demand is drawn
from the account helm would place new work on, spilling to the next in that
order. The order is `chooseProfile`'s, from the one pure ranking both use
(`placement` in `src/host/forecast.ts`): known room that lasts first, the
largest expected leftover at the week's reset per hour left; then those at their
pace out before their reset; then those at 80% or over. So quota about to lapse
is spent first, as helm spends it, and the forecast does not count as lost room
helm would in fact use. (The simulation sees only the weekly window, so it
leaves out `chooseProfile`'s 5-hour check.) An account resets to 0 at its reset,
then every 7 days after; one with no figures is fresh, its week starting when
first drawn on. A step whose demand cannot be met is dry; consecutive dry steps
are a gap, ending when some account resets.

## The 5-hour warning

The weekly forecast does not look at 5-hour windows, but an account can still
hit one mid-afternoon with no warning. So each 5-hour window (any window named
`five_hour`, other-models pools included) also gets a `rate`, over a shorter
look-back (`shortRate` in `src/host/forecast.ts`):

- The climb over the last 45 minutes of its current run, from the last sample
  before then, else the first within it. Samples from before its last reset are
  left out.
- With under 10 minutes of that, its average since it began (reset less 5
  hours), once it has run 15 minutes; before that, nothing.

At that pace, `shortHitAt` says when it reaches 100%. If that is before its
reset, and it is at least 20% used (less is noise), the account is **on pace to
hit its limit**:

- Its usage row says `5h 35% → ~11:40a` in the reset's place, amber (the blocked
  red is kept for an account already at its limit): the row's bar and percentage
  are the week's, so the glance gives the 5-hour window's own use. Its hover
  says how used the window is and when it resets, when it would hit, and that
  helm starts new work elsewhere first.
- The Usage head, open or folded, says `⚠ Gemini 5h 35% → ~11:40a`, after any
  `⛔ … blocked` and before the weekly forecast.
- `chooseProfile` ranks it with accounts that run short of their week: after
  every account with room, so new sessions and sub-agents go elsewhere when they
  can. It is not refused: alone, it is still chosen.

## Left out, on purpose

- 5-hour windows in the weekly forecast: they refill within hours; the warning
  above covers them. Model-specific weekly windows (Opus, Sonnet) and Gemini's
  other-models weekly pool likewise.
- Plans of different sizes: a percent of one account is taken as a percent of
  any other.
- Reserve accounts and usage credits are not coverage.
- A Needs-you nudge: the line is enough to start; add one if it is missed.
