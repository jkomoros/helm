# helm on SidePulse: a prototype

## Why

A SidePulse Pro is eight RGB LEDs that sit in a MacBook Pro's SD slot. The owner
wants it to be first of all a helm indicator: something at the edge of vision
that says how helm is doing without a glance at the page, beautiful first and
information-dense second. This directory is the design and a working prototype.
helm itself is not changed yet; "The helm side" below is the proposal.

## What the device can do, and how it is driven

- 8 addressable RGB LEDs in a row, about 60 frames per second,
  `brightness 0..255`.
- A program is a small text file, `LEDS.LED`: at most 512 bytes and 20 lines.
  Each line is a keyframe: colours for all LEDs, by position or by index
  (`3:#19E3C2`), each with a duration, an easing (`linear`, `ease`, `ease-in`,
  `ease-out`, `ease-in-out`, `cosine`, `pulse`, `none`) and a delay. `roll`
  rotates the strip. One `repeat` marker per program, either forever or `N`
  times followed by more lines. A new program starts from whatever is showing,
  so a change between programs is a smooth blend, never a cut.
- The SidePulse daemon (`sidepulse service`) owns the display. It shows agent
  status from its own hooks, and offers a local Unix-socket command, `write_led`
  with `hold_seconds` (at most 3600), that shows another program and pauses its
  own display until the hold lapses. That is the way in this prototype uses:
  local, documented by the CLI, and self-healing, because if the writer dies the
  daemon takes its display back. There is also a per-device "Custom" display
  mode in SidePulse's settings that leaves the device to others entirely.
- Its own firmware engine ships as `sdled.wasm` in the installed package.
  `engine.ts` loads it from there, so every program is checked by the real
  parser before it reaches the device, and the preview renders what the LEDs
  would show.

No cloud service, account or token is involved: the daemon socket and the
mounted volume are local.

## The visual language

The strip has three regions, read from the beacon end:

```
0      1  2  3  4  5  6      7
you    ───── the tide ─────  status
```

**Baseline, always on: the tide.** Its colour is sea glass (`#19E3C2`). One LED
lights per working session, and a soft wave runs across them, then rests. The
rest shortens as more sessions work, so the strip breathes faster when helm is
busy and slows to stillness when it is not. Parked sessions glow a dim violet
just past the tide. Why: a breathing light is ambient, never demanding, and its
width and tempo give the count without anyone reading a number.

| State                      | Pattern                                                                              | Why it feels right                                            |
| -------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------- |
| Nothing working            | one slow indigo breath in the middle two LEDs                                        | helm is alive and at rest: a sleeping pulse, not a dead strip |
| N working                  | N sea-glass LEDs with a wave across them; the rest between waves shortens as N grows | busier is faster, like breath                                 |
| Parked                     | dim violet LEDs after the tide                                                       | there, but asleep                                             |
| Needs you (1)              | LED 0 breathes coral-magenta                                                         | the one warm colour on the strip, at your end of it           |
| Needs you (2+)             | the beacon breathes twice as often                                                   | more waiting, more insistent, still not a flash               |
| Quota running low          | the tide warms from sea glass toward amber as the highest account passes 70% used    | a change of temperature you notice before you mean to         |
| Dreaming (spare-quota run) | lavender braided into every other tide LED                                           | spare quota at work, gently different from your own work      |
| Burn alert                 | an ember flickers at the status end                                                  | fire, small and contained                                     |
| Update offered             | the status LED holds a faint gold with a glint each wave                             | a present waiting, not a demand                               |
| Draining for restart       | the gold breathes slowly                                                             | waiting on sessions                                           |
| Restarting                 | quick gold                                                                           | imminent                                                      |
| Red main                   | the tide itself runs red, and the status LED breathes red                            | serious and impossible to miss, but a calm tide, not a siren  |
| Keep-awake                 | the strip never goes fully black: a near-invisible floor                             | the Mac is being held awake, felt more than seen              |
| Quiet mode                 | everything at brightness 48, the beacon stands down                                  | the owner is demoing: the strip should not perform            |

**Events: short one-shot flourishes**, each ending on the next baseline's
resting frame so the hand-back is seamless:

| Event                   | Flourish                                                                                         | Why                                               |
| ----------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------- |
| Something new needs you | a coral comet walks from the status end to LED 0, twice, and stays as the beacon                 | something walked up to you and is waiting         |
| A PR landed             | a green bloom from the centre outward, four white sparks, a green afterglow                      | a small celebration that is over in three seconds |
| Main went red           | three slow red swells of the whole strip                                                         | urgent, but swells, not strobes                   |
| Main is green again     | one green wash from end to end                                                                   | all clear                                         |
| Update ready            | a gold glint runs to the status end and settles there                                            | it arrived, and it stays parked there             |
| Burn alert              | an ember flickers four times                                                                     | look at the Usage panel                           |
| helm restarting         | the strip drains toward the status end, which waits in gold; on return a sea-glass wipe fills it | a visible goodbye and hello                       |

Urgency is kept for what deserves it. Nothing in the baseline flashes. Only red
main colours the whole strip, and only the comet moves fast.

## Try it

```sh
deno run -A scripts/sidepulse/demo.ts --check                 # every program through the firmware parser
deno run -A scripts/sidepulse/demo.ts --preview /tmp/sp.html  # animated preview (embeds the local sdled.wasm)
deno run -A scripts/sidepulse/demo.ts --play                  # the tour on the device, about 100 s
deno run -A scripts/sidepulse/demo.ts --play --only 3         # one scene
```

`--play` borrows the device with `write_led` holds. When the last hold lapses,
about 1.5 s after the tour, the daemon takes its display back. Nothing is left
running.

## The helm side (proposed, not built)

It stays generic, per CLAUDE.md: helm knows nothing about SidePulse.

1. **Config, `indicator.command`:** a list of words, run with no shell, like
   `selfPark.refReaders`. Left out, there is no indicator.
2. **A long-lived child.** helm starts the command at startup, writes
   newline-delimited JSON to its stdin, and restarts it with backoff if it
   exits. Two kinds of lines:
   - `{"type":"state", ...}` on start and on every change, debounced to about
     250 ms. It carries `sessions {working, idle, parked}`, `needsYou {count}`,
     `update` (`none|offered|draining|restarting`), `quiet`, `redMain`,
     `accounts [{provider, used, spare}]`, `burn`, `keepAwake`. It is built in
     `src/host/indicator.ts` from the same sources helm_status and the overview
     read.
   - `{"type":"event","name":...}` for `needs-you`, `landed`, `red-main`,
     `main-green`, `update-offered`, `burn` and `restart-down`. Most are derived
     by diffing consecutive snapshots. `landed` comes from the landing watcher
     when a session's PR merges. `restart-down` is sent just before helm exits
     for an update.
3. **The adapter.** It lives outside helm's tracked code, for example
   `~/.config/helm/indicators/sidepulse/`, or as an example under `examples/`.
   It reads those lines, plays a flourish and then the baseline (this
   directory's `patterns.ts`), and writes through the daemon's `write_led`. It
   renews a 3600 s hold every 20 minutes, so a crashed adapter or helm hands the
   display back to SidePulse within the hour. That keeps device writes to
   roughly one per change plus three an hour.

The same pipe drives anything else: a Hue lamp, a Stream Deck key, a tmux status
segment. Each would be a different adapter, with no change to helm.

## Open questions

- Which end of the strip is nearest the user depends on the slot. A `--flip` in
  the adapter covers it.
- SidePulse's own hooks are installed in `~/.claude`, `~/.codex` and others.
  helm sessions running on other profiles are not seen by them. Once helm owns
  the display, those hooks add nothing for helm, but they still cover agents run
  outside helm.
