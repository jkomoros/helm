# Quota spend (24h)

The question: a provider is running dry before its week resets. Which sessions
are spending it, what set them going, and what can I change?

## What the user sees

**Quota spend (24h)**, a panel opened from the Usage panel's detail ("Quota
spend (24h) →") or the header's ⋯ menu. For the last 24 hours, per provider,
most spent first:

- A head: `Gemini · ~43% of an account's week · 128M tokens`.
- What started the turns that spent it:
  `Started by agents 52% · restarts 40%
  · wake-ups 4% · you 3%`. Restarts are
  amber from 20%.
- Flags, each linking to its session:
  - **Restarts** started 20% or more of it: each restart cuts off the sessions
    at work, and each is resumed with its whole context read again.
  - A session asked **3 or more times for the same permission** (by the
    request's digest): typically a request a restart dropped, asked again after
    each resume.
  - Sessions on the **top effort tier** (a model whose name ends in `xhigh` or
    `max`) spent 20% or more of it.
- The top 6 families (a root and everything below it) and the top 6 sessions,
  each with its share of the provider's spend and, where known, its part of an
  account's week. A session row offers **Stop** (its turn), **Park** and
  **Open**, the page's own commands, sent as the user's.

## The figures

- **Spend** is weighted tokens, as the coordinator meters it (`burnOf`,
  `docs/coordinator.md`): fresh input 1, cache write 1.25, cache read 0.1,
  output 5. Claude per message, Codex per call, Antigravity per turn at its end.
- **What started a turn** is the newest of these in the session's log before the
  spend: `helm.prompt` (the user's, or helm's own by its origin's reason: a
  wake-up, spare quota's dreams, else helm), `helm.resumed` (a restart),
  `helm.bus.delivered` (another session), `helm.wait-end` (a wake-up).
- **Of a week**: each account's climb in its weekly window over the day (rises
  between the usage samples kept for the forecast, `limit_samples`; a reset
  counts as nothing), shared among the sessions on that account in proportion to
  their spend. Spend outside helm on the same account is shared out too: it
  cannot be told apart.

## Where it lives

- `src/host/spend.ts`, pure: what started a turn, a session's tally, the climbs,
  the report and its flags.
- `Store.burnEvents`: each session updated in the day, with its metered,
  starting and permission events since then, `native` cut down in SQL to the
  fields read. About a second on a large log, so `Host.burn()` reuses its answer
  for two minutes, and is only asked when the panel opens or is refreshed.
- `HostApi.burn()`, over the socket as `burn`; the panel is
  `src/client/spend-view.ts`.

## Left out, on purpose

- Moving a session to another provider: helm moves sessions between accounts of
  one provider only. The panel says where the quota goes; starting new work
  elsewhere is the user's.
- An agent's recommendation, as the resume ranker gives: the flags cover today's
  waste; add one if they miss what matters.
- A history beyond one day, and a live feed: it is read when looked at.
