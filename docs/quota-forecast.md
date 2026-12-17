# Quota forecast

The question: at the rate I am going, will every account of a provider run dry
before its weekly window resets, and if so, when and for how long?

## What the user sees

One line under the Usage head:

- `On track`, muted, when no provider is projected to run dry within a week.
- `⚠ Claude dry Fri 3p–Sat 9a`, amber, for the first gap of the provider that
  runs dry soonest. `dry now–…` when it already is; `dry from Fri 3p` when the
  gap outlasts the week projected.

Its hover, and the open panel, give each provider: how fast it is used
(`~38% of an account a day`), across how many accounts, and its gap or that it
lasts. Nothing shows until some account has a weekly rate.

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
from the least-used account with room, spilling to the next (a simpler rule than
`chooseProfile`, which helm picks by: enough to see whether the accounts
together last). An account resets to 0 at its reset, then every 7 days after;
one with no figures is fresh, its week starting when first drawn on. A step
whose demand cannot be met is dry; consecutive dry steps are a gap, ending when
some account resets.

## Left out, on purpose

- 5-hour windows: they refill within hours, and the usage rows already show
  them. Model-specific weekly windows (Opus, Sonnet) and Gemini's other-models
  pool likewise.
- Plans of different sizes: a percent of one account is taken as a percent of
  any other.
- Reserve accounts and usage credits are not coverage.
- A Needs-you nudge: the line is enough to start; add one if it is missed.
