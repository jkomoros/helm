# The strip's language: what helm says on eight LEDs

## Why

The first prototype (README.md) showed that a SidePulse strip can be a lovely
ambient helm indicator, but it covered a handful of states picked by hand. helm
knows much more that a user might want at the edge of vision: a question that
has waited half an hour, a usage limit that froze three sessions, a red main
that someone else already has, an answer the user asked to be told of. Without a
language, each new state would grab a colour and a blink, and in a few months
the strip would be a christmas tree nobody can read, and one that cries wolf.

This document takes every user-relevant state in helm, decides which earn a
place on the strip and how, and fixes a small grammar (places, colours, motions,
priorities, counts, time) that the rest must fit. It also names the `state` and
`event` lines the helm side sends. It supersedes the "visual language" tables in
README.md; `patterns.ts` is its reference implementation and `tour.ts` walks
through it (`deno run -A scripts/sidepulse/demo.ts
--preview /tmp/sp.html`).

Three rules sit under everything else:

1. **Calm is the default.** With nothing for the user, the strip breathes and
   nothing else. No state that needs nothing from the user may flash.
2. **Coral is the user's alone.** One colour means "you are needed", and it
   appears nowhere else, so it never has to be read twice.
3. **Everything that asks rises, holds, then settles.** Nothing nags forever. A
   thing left for an hour was left on purpose: it stays visible, quietly.

## Inventory

"Earns": **A** ambient (part of the looping baseline), **E** event (a one-shot
flourish), **A+E** both, **—** not on the strip.

### Sessions

| State                                                        | Source in code                                         | Earns | Pattern                                                                                                                                                                    |
| ------------------------------------------------------------ | ------------------------------------------------------ | ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| working                                                      | `SessionRecord.status === "working"`                   | A     | one sea-glass tide LED each, a wave across them; rest between waves shortens as the count grows                                                                            |
| working, more than six                                       | same                                                   | A     | all six lit; the wave's crest whitens toward 50% as the count reaches 12                                                                                                   |
| working in a spare-quota run                                 | `SpareRun.rootId`/`teamId` family, `endedAt === null`  | A+E   | lavender tide LEDs after your own; `spare-start` is a lavender ripple                                                                                                      |
| listening (a background task will wake it)                   | `status === "listening"`, `running[]`                  | A     | a dim sea-glass LED after the working ones, joining the wave at a third of its height                                                                                      |
| idle                                                         | `status === "idle"`                                    | —     | idle is the absence of work; nothing to show                                                                                                                               |
| waiting (a held act)                                         | `status === "waiting"`, `HeldAct.status === "pending"` | A     | counted by the beacon (below)                                                                                                                                              |
| error                                                        | `status === "error"`                                   | E     | `session-error`: one rust flicker where the tide ends. Not ambient: an errored session resumes on the next prompt and may sit for days, so a standing light would be noise |
| parked by the user                                           | `StoredSession.parked`                                 | —     | helm's own `quiet()` takes it out of Needs you; the strip honours the same choice                                                                                          |
| self-parked (its own wait)                                   | `SessionRecord.wait`, `!wait.user`                     | —     | as parked: waiting on CI or a merge is not the user's concern until it wakes                                                                                               |
| paused by a usage limit                                      | `wait.limit` (docs/limit-stop.md)                      | A+E   | a still dim-amber tide LED: frozen, no wave. `limit-paused` is a frost sweep; `limit-lifted` a thaw                                                                        |
| held (draining, quiet, overage, turns spent, above archived) | `SessionRecord.held` (`HeldReason`)                    | —     | each is a consequence of a global state shown elsewhere (update drain, demo, overage and burn in the beacon)                                                               |
| unread                                                       | `SessionRecord.unread`                                 | —     | always some; a standing light for it would never go out                                                                                                                    |
| context filling                                              | `SessionRecord.context`                                | —     | the agent's business, not a glance's                                                                                                                                       |
| sub-agents                                                   | `SessionRecord.subagents`                              | —     | they are inside a session that is already working                                                                                                                          |

### What waits on the user (the beacon)

| State                                     | Source in code                                    | Earns | Pattern                                                                                                                                                                        |
| ----------------------------------------- | ------------------------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| a question its turn ended on              | `asks`, no `awaits`                               | A+E   | beacon count; `needs-you` comet when the count rises                                                                                                                           |
| approval (an act, model switch, hand-off) | `awaits.kind === "action"`, `awaits.approve`      | A+E   | beacon count                                                                                                                                                                   |
| pitch or plan to decide                   | `awaits.kind === "pitch" \| "plan"`               | A+E   | beacon count                                                                                                                                                                   |
| a message to send for it                  | `awaits.send`                                     | A+E   | beacon count                                                                                                                                                                   |
| an action outside helm                    | `awaits.action` (waiting_on_user)                 | A+E   | beacon count                                                                                                                                                                   |
| deadline passed on its wait               | `awaits.kind === "deadline"`                      | A+E   | beacon count                                                                                                                                                                   |
| a held act (permission prompt)            | `HeldAct` pending, by session                     | A+E   | beacon count                                                                                                                                                                   |
| a message held for the user's yes         | `busVets`                                         | A+E   | beacon count                                                                                                                                                                   |
| usage credits: overage held               | `overage === "held"`                              | A+E   | beacon count                                                                                                                                                                   |
| burn flag                                 | `SessionRecord.burn` (on a family root)           | A+E   | beacon count, plus an ember in the sky; `burn` flourish                                                                                                                        |
| CI broke on a change                      | `lifecycle.failed` (`lifecycleNeedsYou`)          | A+E   | beacon count; `ci-failed` is a rust stumble that steps up to the beacon                                                                                                        |
| a profile signed out                      | `HostDescription.signedOut`, `login` notification | A+E   | beacon count: only the user can sign in                                                                                                                                        |
| how long they have waited                 | `asks` since the turn ended; `HeldAct.createdAt`  | A     | the beacon rises, holds, settles (see "Time")                                                                                                                                  |
| kind of ask                               | `asksLabel()`                                     | —     | deliberately not encoded: the user needs "something waits, how many, how long". The kind is one glance at the page away, and five beacon colours would be five things to learn |

Everything in this table is already counted by `waitingCount()` in
`src/client/attention.ts`, except burn (in `waitsOnYou` only) and sign-outs. The
beacon count is `needsYou.count + needsYou.signedOut`.

### News for the user

| State                              | Source in code                               | Earns | Pattern                                                                                                               |
| ---------------------------------- | -------------------------------------------- | ----- | --------------------------------------------------------------------------------------------------------------------- |
| an answer they asked to be told of | `SessionPhase.answer.flagged` / `.ready`     | A+E   | `answered`: a pale-blue sparkle by the beacon; then the beacon LED glows faint pale blue while nothing needs the user |
| PR landed                          | `lifecycle`, `stage === "landed"`, `!failed` | E     | `landed`: green bloom from the centre, one white spark per PR coalesced                                               |
| change shipped (deployed, active)  | `lifecycle.stage === "deployed" \| "active"` | E     | `shipped`: a green streak runs away from the user, off the sky end                                                    |
| plan progress, pitches decided     | `SessionPhase.plan`, `.pitch`                | —     | the overview's job                                                                                                    |
| a session asks to be archived      | `archiveRequest`                             | —     | housekeeping, not news                                                                                                |

### helm itself and the world around it (the sky)

| State                                     | Source in code                                                            | Earns | Pattern                                                                                                                                        |
| ----------------------------------------- | ------------------------------------------------------------------------- | ----- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| red main, no one on it                    | `RedCiCard.state === "red"`                                               | A+E   | `red-main`: three slow red swells; then the sky breathes red, and for its first ten minutes the tide runs red too                              |
| red main, one of your sessions fixing     | `state === "fixing"`                                                      | A+E   | sky breathes red toward sea glass: being mended. `red-main-claimed` touches the sky with sea glass                                             |
| red main, someone else has it             | `state === "owned" \| "claimed"`                                          | A     | a still, dim red sky: known, handled, no motion                                                                                                |
| main green again                          | last card gone                                                            | E     | `main-green`: one green wash                                                                                                                   |
| quota pressure                            | `ProfileLimit.utilization`, `.rate`, `.resetsAt` (docs/quota-forecast.md) | A     | the tide warms from sea glass to amber as the worst window's projected use at reset goes 85% → 100%                                            |
| an account blocked by a limit             | `blockedUntil` (src/client/usage.ts), limit-stop                          | A     | a slow amber breath in the sky                                                                                                                 |
| overage allowed (spending credits)        | `overage === "allowed"` on a working session                              | A     | a steady ember breath in the sky: money is being spent                                                                                         |
| burn                                      | `BurnFlag`                                                                | A+E   | a quick ember flicker in the sky                                                                                                               |
| spare-quota offer waiting                 | `HostDescription.spareOffers`                                             | A     | a lavender glint in the sky: a present, not a demand                                                                                           |
| spare run going                           | `SpareRun.endedAt === null`                                               | A+E   | lavender in the tide (sessions above)                                                                                                          |
| dreams proposed                           | `Dream.status === "proposed"`                                             | —     | a backlog, not a moment                                                                                                                        |
| update offered                            | `UpdateStatus`, passed, `!approved`                                       | A+E   | `update-offered`: gold glint runs to the sky; then a faint gold glint each wave                                                                |
| update accepted, waiting                  | `approved`, `whenIdle`                                                    | A     | gold breathes slowly in the sky                                                                                                                |
| draining                                  | `draining[]`                                                              | A     | same gold breath                                                                                                                               |
| drain stalled                             | `stalled`                                                                 | A     | the breath brightens (the page offers Now)                                                                                                     |
| restarting                                | `restarting`                                                              | A+E   | quick gold; `restart-down` drains the strip toward the sky, `restart-up` wipes sea glass back in                                               |
| update failed its checks                  | `UpdateStatus.failure`                                                    | —     | handed to a fixer session; the orchestrator owns it                                                                                            |
| helm gone (crashed, killed)               | stdin closed without `restart-down`, or no line for 60 s                  | A     | adapter-side `gone()`: a slow dim gold heartbeat at the sky end, under a short hold, so SidePulse takes the strip back if helm does not return |
| quiet: a demo                             | `QuietStatus.demo`                                                        | A     | one faint still indigo light at the sky end; nothing else, no events (they are recapped when quiet ends)                                       |
| quiet: low battery                        | `QuietStatus.lowBattery`                                                  | A     | brightness 64; the tide holds still at its rest level; the beacon keeps flashing                                                               |
| keep-awake holding                        | `KeepAwakeStatus.holding`                                                 | A     | unlit LEDs keep a near-invisible floor (#010504): felt more than seen                                                                          |
| screen locked                             | `KeepAwakeStatus.locked`                                                  | A     | adapter: nobody is looking, so events are queued and recapped on unlock                                                                        |
| CPU load, heavy sessions                  | `LoadStatus`                                                              | —     | the Mac's own fans say it, and it is seldom the user's to act on                                                                               |
| remote machines hot or disconnected       | `RemoteCpuStatus.hot`, `MachineDescription.connected`                     | —     | rare, and the chips say it; see Open questions                                                                                                 |
| teams, templates, claims, checkout report | various                                                                   | —     | the page's business                                                                                                                            |

## The grammar

### Places

```
0        1   2   3   4   5   6        7
beacon   ─────── the tide ───────     sky
you      your sessions at work        helm's own weather
```

The prototype's three regions stay; what changed is what each holds.

- **Beacon (LED 0):** only the user. Coral when something waits on them, faint
  pale blue when an answer they asked for is ready, dark otherwise.
- **Tide (LEDs 1–6):** one LED per session at work, filled from the beacon end
  in this order: your own working, spare-quota working, listening, paused by a
  limit. Over six, working sessions keep their places and quieter kinds give
  way. Parked and self-parked sessions are no longer shown (the prototype's
  violet): helm already treats them as out of the user's way.
- **Sky (LED 7):** helm's own condition, one or two at a time by priority.

The end of the strip nearest the user is the beacon end; `--flip` in the adapter
covers a slot that faces the other way.

### Palette

Families carry the meaning, so a new state picks its family first: cool is work,
warm is attention, gold is helm, green is good news.

| Colour    | Hex       | Means                                                      |
| --------- | --------- | ---------------------------------------------------------- |
| sea glass | `#19E3C2` | your sessions at work                                      |
| lavender  | `#9B7BFF` | spare quota at work, or offered                            |
| indigo    | `#3B36C8` | helm at rest, or hushed                                    |
| coral     | `#FF2D6F` | you are needed (only ever on the beacon, or walking to it) |
| pale blue | `#6FA8FF` | something you asked to hear about                          |
| amber     | `#FF8A1F` | scarcity: quota running out, a usage limit                 |
| ember     | `#FF4A00` | quota on fire: burn, or credits being spent                |
| red       | `#FF1A0A` | main is broken                                             |
| rust      | `#B0300C` | a stumble: a crash, a CI failure                           |
| gold      | `#FFB020` | helm itself: update, drain, restart                        |
| green     | `#3CFF7A` | landed, shipped, all clear                                 |
| white     | `#FFFFFF` | sparks only, inside a celebration                          |

### Motion

| Primitive                                     | Easing                     | Means                                                                 |
| --------------------------------------------- | -------------------------- | --------------------------------------------------------------------- |
| **breath**: slow rise and fall, 1.8 s         | `cosine`, `pulse`          | a standing condition; alive, not urgent                               |
| **wave**: pulses staggered along the tide     | `pulse` with per-LED delay | work in progress; its tempo is how busy helm is                       |
| **still**: no motion at all                   | none                       | known and handled, or paused (red someone else has, a frozen session) |
| **group flash**: 1–4 quick flashes, then dark | `pulse`, 300–420 ms        | a count, read like a lighthouse's characteristic                      |
| **glint**: one short pulse per cycle          | `pulse`, 600–700 ms        | something on offer                                                    |
| **flicker**: hard on/off                      | `none`                     | something going wrong right now: burn, a crash                        |
| **comet**: a pulse walking along the strip    | staggered `pulse`          | something came to you (toward the beacon) or left (toward the sky)    |
| **bloom**: from the centre outward            | staggered `ease-out`       | celebration                                                           |
| **swell**: the whole strip                    | `pulse`, 700 ms × 3        | the one alarm: main went red                                          |
| **sweep**: a colour washing along the tide    | staggered `ease-out`       | a change of the tide's state (frost, thaw, spare work starting)       |

Direction carries meaning: toward the beacon is "for you" (needs-you comet, CI
stumble); away from it is "gone out into the world" (shipped, update arriving at
the sky).

### Compositing and priority

The baseline has four lines and composes all three places at once:

1. the resting frame (every LED's trough colour);
2. the wave across the tide, and the sky's first condition;
3. the beacon's group, one line per flash, so the flashes read as one group;
4. the rest between waves, with the sky's second condition pulsing in it.

So the beacon, the tide and the sky never compete: each has its own LEDs. The
only cross-region effects are red main tinting the tide (for ten minutes) and
quota warming it, and those only change the tide's colour, not its shape.

**Sky priority**, most pressing first; the baseline shows the first two:

1. restarting (quick gold)
2. red main, no one on it (red breath)
3. an account blocked by a usage limit (amber breath)
4. burn (ember flicker)
5. red main, yours fixing it (red toward sea glass)
6. spending usage credits (ember breath)
7. update accepted or draining (gold breath; brighter when stalled)
8. red main, someone else has it (still dim red)
9. spare-quota offer (lavender glint)
10. update offered (gold glint)

**Event priority**, when several arrive together: `restart-down` > `red-main` >
`needs-you` > `ci-failed` > `burn` > `limit-paused` > `landed` = `shipped` >
`main-green` > `red-main-claimed` > `limit-lifted` > `update-offered` >
`answered` > `spare-start` > `session-error` > `restart-up`. The adapter keeps a
short queue: a higher event interrupts a lower one's flourish; equal or lower
events wait their turn; several of one kind within five seconds coalesce into
one flourish with a count (`flourish(e, s, view,
n)`), which adds sparks, never
length. A queue deeper than three drops the lowest. Each flourish ends on the
baseline's resting frame for the state after it, so the hand-back never cuts.

### Counts

- **Working sessions:** one tide LED each, up to six; beyond that the wave's
  crest whitens and its tempo keeps rising (rest between waves:
  `max(500, 2600 − 350·n)` ms).
- **What waits on you:** the beacon flashes in groups, one flash per item, up to
  four, once per cycle: a lighthouse's characteristic. Four or more look the
  same; past four the exact number belongs to the page.
- **PRs landed together:** sparks in the bloom (three plus one per PR, up to
  six).
- Everything else is presence, not a count: one red main or three is "main is
  red".

### Time

The beacon is the only place whose intensity follows the clock:

- **Rise:** from the moment the oldest item began waiting, peak brightness
  climbs from 70% to 100% and flashes quicken from 360 ms to 300 ms over 15
  minutes.
- **Hold:** at full strength while new things keep arriving.
- **Settle:** once nothing new has arrived for an hour, the beacon drops to a
  30% level and stays there. A new item resets it, with a comet.

Urgency is quantized to quarters (`urgency()` in patterns.ts), so the adapter's
one-minute tick rewrites the device only when a step changes: a handful of
writes in a quarter hour, then none.

The same rise-and-settle shape governs red main: the tide runs red for the first
ten minutes of an unclaimed red, then only the sky keeps it.

### Night, quiet and away

- **Night** (adapter's clock, default 22:00–07:00, configurable): brightness 28,
  rests between waves three times longer. The same language, whispered.
  Flourishes other than `needs-you`, `red-main` and `restart-*` are skipped.
- **A demo** (`quiet.demo`): one faint still indigo light at the sky end and
  nothing else. Events are queued, not played.
- **Low battery:** brightness 64, the tide holds still; the beacon still counts.
- **Screen locked** (`keepAwake.locked`): events are queued.
- **Recap:** when a demo ends or the screen unlocks, the adapter plays what was
  queued, coalesced by kind and in event priority, at most four flourishes, then
  the baseline. Coming back to the laptop, the strip tells you what happened
  while you were away.

### Fitting 512 bytes and 20 lines

- The baseline is four lines plus up to four beacon lines, `brightness` and
  `repeat`: at most 11 lines.
- Full frames use positional colours (8 bytes an LED instead of 10, trailing
  blacks left out: a short positional list sets the rest to black); LEDs that
  share a timing share one segment.
- `baseline()` composes at full detail, measures, and if it is over the limit
  drops ornaments in order: the sky's second condition, the wave's stagger
  (which lets tide LEDs merge into one segment), then the beacon's group down to
  two. Over 3,000 random snapshots the largest baseline was 427 bytes, so the
  fallbacks are a guard, not a habit.
- Flourishes are a fixed shape each, 100–380 bytes. Every program in the tour
  and the fuzz passes SidePulse's own firmware parser (`--check`).

## The schema

The pipe is the parent's `src/host/indicator.ts`: newline-delimited JSON on the
indicator command's stdin. **v1** below is what it sends today; **v1.1** fields
are additive and optional, so an adapter that does not know them ignores them,
and `patterns.ts` falls back when they are missing.

### `state`

```ts
{
  type: "state",
  v: 1,
  at: string,                       // ISO time of the picture
  sessions: {                       // not archived, role !== "claims"
    working: number,                // status "working", not quiet()
    listening: number,              // status "listening"
    idle: number,
    waiting: number,                // status "waiting" (held act)
    error: number,
    parked: number,                 // quiet(): parked or own wait
    spare?: number,                 // v1.1: of working, in a live SpareRun's family
                                    //   (rootId, or teamId members)
    limitPaused?: number,           // v1.1: of parked, wait.limit set
  },
  needsYou: {
    count: number,                  // waitingCount() in attention.ts
    asks: number, held: number, decisions: number, ciFailed: number,
    signedOut?: number,             // v1.1: HostDescription.signedOut, profiles in use
    oldestAt?: string | null,       // v1.1: earliest start of anything counted:
                                    //   turn end of an asks, HeldAct.createdAt,
                                    //   lifecycle notice time, bus vet time
    newestAt?: string | null,       // v1.1: the latest of the same
  },
  answers?: number,                 // v1.1: sessions with phase.answer.flagged
  update: "none" | "offered" | "accepted" | "draining" | "restarting",
  updateStalled?: boolean,          // v1.1: UpdateStatus.stalled
  quiet: { demo: boolean, lowBattery: number | null },
  redMain: {
    count: number,                  // RedCiStatus.cards.length
    claimed: number,                // cards with state !== "red"
    repos: string[],
    fixing?: number,                // v1.1: state === "fixing"
    unclaimedSince?: string | null, // v1.1: min(card.since) over state "red"
  },
  quota: { profile: string, window: string, used: number }[],
  quotaMax: number,
  quotaPressure?: number,           // v1.1: max over windows of
                                    //   utilization + rate · hours to resetsAt
                                    //   (forecast.ts projectedHeadroom), capped at 1.5
  blocked?: number,                 // v1.1: providers whose every unpaused account
                                    //   is blocked (blockedUntil > now)
  overage?: number,                 // v1.1: working sessions with overage "allowed"
  burn: number,                     // sessions with a BurnFlag
  spareRuns: number,                // SpareRun.endedAt === null
  spareOffers?: number,             // v1.1: HostDescription.spareOffers.length
  keepAwake: {
    on: boolean, holding: boolean,
    locked?: boolean | null,        // v1.1: KeepAwakeStatus.locked
  } | null,
}
```

Note for the pipe: with `oldestAt`, `newestAt` and `unclaimedSince` in the
picture, the adapter needs a clock tick (it has one) to age them; helm need not
resend the picture as time passes.

### `event`

```ts
{ type: "event", name: EventName, at: string,
  sessionId?: string, text?: string,
  stage?: string,                   // v1.1, on lifecycle events: the notice's stage
  count?: number }                  // v1.1: how many, when helm coalesced
```

| `name`             | When (derived how)                                                                                                                             |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `needs-you`        | `needsYou.count + signedOut` rose                                                                                                              |
| `landed`           | a new lifecycle notice, `!failed`, `stage === "landed"`                                                                                        |
| `shipped`          | v1.1: a new lifecycle notice, `!failed`, `stage` is `deployed` or `active`. Until helm sends it, the adapter maps `landed` with such a `stage` |
| `ci-failed`        | a new lifecycle notice with `failed`                                                                                                           |
| `red-main`         | `redMain.count` rose                                                                                                                           |
| `red-main-claimed` | v1.1: `claimed` rose while `count` held                                                                                                        |
| `main-green`       | `redMain.count` fell to 0                                                                                                                      |
| `update-offered`   | `update` went `none` → `offered`                                                                                                               |
| `burn`             | `burn` rose                                                                                                                                    |
| `restart-down`     | helm is stopping to restart (`Indicator.stop(true)`)                                                                                           |
| `restart-up`       | adapter-side: the first `state` after a `restart-down`                                                                                         |
| `session-error`    | v1.1: `sessions.error` rose                                                                                                                    |
| `limit-paused`     | v1.1: `sessions.limitPaused` rose                                                                                                              |
| `limit-lifted`     | v1.1: `sessions.limitPaused` fell                                                                                                              |
| `answered`         | v1.1: `answers` rose                                                                                                                           |
| `spare-start`      | v1.1: `spareRuns` rose                                                                                                                         |

All but `restart-down` and the lifecycle ones are picture diffs, so an adapter
could derive them itself; helm sending them keeps every adapter simple and
consistent.

### What the adapter owns

- the clock: `urgency()`, red's ten minutes, night;
- the event queue, coalescing and the recap;
- the hold: renew a `write_led` hold well inside its length. A long hold (the
  prototype's 3600 s) means a killed adapter leaves a stale, calm strip for up
  to an hour; prefer about 300 s renewed every 60–120 s, if re-sending the same
  program does not restart its animation (open question);
- `gone()`: on stdin closing without `restart-down`, or 60 s without a line,
  show the gold heartbeat under a hold of a few minutes and then let SidePulse
  have the strip. A dead helm must never look like a calm one.

## Open questions

1. **Does re-sending the same program restart it?** If `write_led` with an
   unchanged program restarts the animation, short hold renewals would show a
   hiccup every minute; then renew with `hold_seconds` alone if the daemon
   allows, or accept a longer hold. Needs one test on the device.
2. **Should the beacon say "a held act" apart from "a question"?** A held
   permission prompt stalls a working turn; a question ends one. I left them the
   same (count only). If held acts turn out to matter more, a second
   characteristic (a long flash among the short ones) would say it without a new
   colour.
3. **Remote machines.** A linked Mac going hot or disconnecting while a session
   uses it may deserve a sky entry (amber glint). Left out until it proves to
   matter.
4. **Night hours** come from the adapter's config; should helm's quiet mode grow
   a scheduled "night" that the page also honours (no chime)? Then the strip
   would read it from `quiet` instead.
5. **Several helms or machines.** One strip per helm is assumed. A user with
   helm on two Macs, each with a strip, is fine; one strip showing two helms is
   not designed.
6. **Signed-out counting** assumes a profile signed out is one thing to do. If a
   profile nobody uses is signed out, it should not count: the helm side should
   count only profiles a live session or the default start uses.
