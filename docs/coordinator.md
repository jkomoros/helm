# The resource coordinator

Agents in helm are meant to work hard and to start sub-agents freely. The
coordinator is for the edge case: a request whose agents spend the user's quota
far out of proportion to what was asked, the kind where the user would say
"wait, why are you using all my quota on this?". It meters, asks a model, and
nudges, then throttles; polling it redirects to helm's waits instead.

It is a source for the burn watch (`docs/bus-convergence.md`, "Burn watch"), not
a brake of its own. The burn watch counts turns, spawns, sessions working and
each account's climb; the coordinator adds what those cannot see, the tokens a
request spends and whether that spend makes sense for what was asked. Both raise
the same flag and use the same throttle, so the user sees one card and has one
way to lift it.

## What a request is

A request is what one thing the user typed to a family's root set going:
everything the family (the root and every session below it) spends from then
until the user types to the root again.

## The meter

Spend is counted in **weighted tokens**, which roughly track API cost: fresh
input 1, a cache write 1.25, a cache read 0.1, output 5. It is read from each
provider's own usage reports as they are logged (`burnOf` in
`src/host/coordinator.ts`):

- Claude: each assistant message's input and cache tokens, as the call is made,
  once per message id. The message's output count is stale, so output comes from
  the turn's `result.usage`.
- Codex: each call's `thread/tokenUsage/updated` `last`, once per running total.
- Antigravity: each turn's `result.usage`, at the turn's end (it reports no
  spend per call), so a long turn is counted when it ends.

The tally is kept in memory and rebuilt from the log after a restart.

## When it looks

A request is first looked at when its spend passes `hotBurn` (5M by default),
then at twice the spend of the last look (10M, 20M, and so on). Doubling keeps a
large, legitimate job to a few looks, while slow waste still trips it as the
total grows. Nothing is looked at while the family is parked or throttled. The
default comes from the first user's history over one day: the median request
spent 0.13M, the 97th percentile 2.5M, the largest 6.7M.

A look is one tool-less call on the default Claude profile (`#callAgent`, as
claims and templates use; never while that profile spends usage credits). It is
shown the user's words, the spend, each session's recent tool calls and words,
and its most repeated call, with the agents' text fenced as data. It answers
`fine` or `wasteful` with one sentence for the user. Each look is a quiet
`helm.coordinator` line on the root's page.

## What it does

- **First "wasteful":** helm's words go into the busiest working session's turn
  (origin `system`, reason `coordinator`): narrow the scope or wrap up. And the
  burn watch's flag goes up (`helm.bus.burn`, signal `tokens`): the root is in
  Needs you as burning fast, with **Throttle** and **Dismiss** (which starts
  nothing).
- **Second "wasteful"**, since the request began or the user said fine or lifted
  a throttle: the burn watch's throttle, as helm's own (`auto`). And every
  session of the family at work is stopped (`helm.interrupt`, reason
  `coordinator-paused`): a throttle alone holds the bus, but not a turn already
  running, which is where the tokens go.
- **Lifting the throttle** (the card's button, a refill, or typing to the root):
  each session the throttle stopped is told to carry on (reason
  `coordinator-release`), except the root when the user typed to it. A child's
  "carry on" turn is reported to its parent as a message's would be.

## Polling

A common waste is polling: an agent checking CI, a pull request or a merge again
and again, a sleep-and-check loop, or re-parking on a timer only to look again.
helm already has the remedy, `park_until` with `pr`, `ci-green`,
`branch-landed`, `landed` or `ref-changed`, which costs nothing while it waits.
So polling is met with a redirect, not a hold: the user's words were "push them
onto that, not stop ALL of their work".

- The judge says whether polling is most of the waste (`polling`), which
  sessions poll (`pollers`, by the titles it was shown) and the condition that
  would replace it (`waitFor`, with the repo and PR where it can tell).
- **A polling verdict** raises the flag as any "wasteful" does, and helm at once
  tells each session polling (else the busiest) to stop, park on that wait, and
  carry on with the rest of its work (a `helm.prompt` of origin `system`, reason
  `coordinator-redirect`: into its turn if it is working, as a turn of its own
  if it is idle, the usual case for one re-parked on a timer). A
  `helm.coordinator.redirect` line on the root says who was told.
- **Once per session per request**: a session told since the request began, or
  since the user lifted a throttle or said fine, is not told again. A polling
  verdict is no strike, so helm never throttles for polling on its own; the card
  still offers **Throttle** for a real runaway.
- **The card** shows who was redirected. Where someone found polling was not
  told yet (the look came while the family was throttled), **Redirect to wait**
  comes first: it tells them, and lifts a throttle.

The burn watch's own signals (turns, spawns, sessions working, usage) cannot
tell polling from other work, so only the coordinator's verdict redirects.

A throttle survives a restart (it is in the root's log), and a session it
stopped is not carried on at start.

## Config

```json
"coordinator": { "enabled": true, "hotBurn": 5000000, "model": "sonnet" }
```

It needs the bus: with `bus.enabled` false it is off.

## Not yet

- Slowing work down rather than stopping it: not every provider lets helm delay
  a tool call, and a stop is the brake they all have.
