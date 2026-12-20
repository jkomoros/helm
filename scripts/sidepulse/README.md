# helm on SidePulse

## Why

A SidePulse Pro is eight RGB LEDs that sit in a MacBook Pro's SD slot. The owner
wants it to be first of all a helm indicator: something at the edge of vision
that says how helm is doing without a glance at the page, beautiful first and
information-dense second. helm tells a configured program its state
(docs/indicator.md). This directory is that program for a SidePulse, and the
design it follows.

- `LANGUAGE.md`: the strip's language. What each of helm's states looks like,
  and why.
- `patterns.ts`: that language as LEDS.LED programs, a looping baseline per
  state and a short flourish per event.
- `adapter.ts`: the program helm runs. It reads helm's pipe and drives the
  device.
- `key.ts`: the strip's key for helm's page: every look, played through the same
  patterns on the firmware engine, and which ones show now.
- `demo.ts`, `tour.ts`, `engine.ts`, `preview.html`: a tour of every pattern,
  checked by SidePulse's own firmware parser, played on the device or rendered
  as an animated page.

## Set up

In `helm.config.json`:

```json
"indicator": { "command": ["deno", "run", "-A",
  "<helm checkout>/scripts/sidepulse/adapter.ts"] }
```

For helm's Status light key (the ⋯ menu), add the key command beside it, with
the same `--flip` and `--night`:

```json
"key": ["deno", "run", "-A", "<helm checkout>/scripts/sidepulse/key.ts"]
```

helm starts it when it starts, after a restart. Options, appended to the
command:

- `--flip`: LED 0, the beacon, at the other end of the strip.
- `--night 22-7`: the hours the strip whispers. `off` turns night off.
- `--dry-run`: print the programs to stderr, and write nothing.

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
  own display until the hold lapses. That is the way in the adapter uses: local,
  documented by the CLI, and self-healing, because if the writer dies the daemon
  takes its display back. There is also a per-device "Custom" display mode in
  SidePulse's settings that leaves the device to others entirely.
- Its own firmware engine ships as `sdled.wasm` in the installed package.
  `engine.ts` loads it from there, so every program is checked by the real
  parser before it reaches the device, and the preview renders what the LEDs
  would show.

No cloud service, account or token is involved: the daemon socket and the
mounted volume are local.

## How the adapter drives it

- It writes each program with `write_led` and a 300 s hold, which pauses
  SidePulse's own display.
- It renews that hold every 90 s with `output_control` `pause_seconds`, which
  extends the pause without writing the device, so a renewal never restarts an
  animation. If the adapter dies, SidePulse takes its display back within five
  minutes.
- The device is written once per change, plus at most one write a quarter-hour
  as the beacon's urgency steps (LANGUAGE.md, "Time").
- If helm goes silent for 65 s, or its pipe closes without `stopping`, the strip
  shows `gone()`: a slow gold heartbeat under a three-minute hold. A dead helm
  never looks like a calm one.
- Events queue by priority and coalesce. During a demo or with the screen
  locked, they are held and recapped on return (LANGUAGE.md, "Night, quiet and
  away").

## Try it

```sh
deno run -A scripts/sidepulse/demo.ts --check                 # every program through the firmware parser
deno run -A scripts/sidepulse/demo.ts --preview /tmp/sp.html  # animated preview (embeds the local sdled.wasm)
deno run -A scripts/sidepulse/demo.ts --play                  # the tour on the device
deno run -A scripts/sidepulse/demo.ts --play --only 3         # one scene
```

`--play` borrows the device with `write_led` holds. When the last hold lapses,
SidePulse takes its display back. Nothing is left running.

## Open questions

- SidePulse's own hooks are installed in `~/.claude`, `~/.codex` and others.
  helm sessions running on other profiles are not seen by them. While helm owns
  the display, those hooks add nothing for helm, but they still cover agents run
  outside it.
