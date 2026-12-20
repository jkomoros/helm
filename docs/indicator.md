# The indicator

## Why

The page shows helm's state only to someone looking at it. An ambient light at
the edge of vision can say how busy helm is, and whether something waits on the
user, without a glance at the page: an LED strip, a smart lamp, a status bar
segment. helm stays generic: it knows no device. It tells a program of the
user's what it knows, and the program decides what to show.

## Config

```json
"indicator": { "command": ["deno", "run", "-A", "~/indicators/strip.ts"] }
```

`command` runs with no shell. A leading `~/` in any word is expanded. `cwd` is
optional. Left out, there is no indicator. A trial start (port 0) never starts
one.

## The key

```json
"indicator": { "command": ["…"], "key": ["deno", "run", "-A", "~/indicators/strip-key.ts"] }
```

`key`, optional, is a command that says what each of the light's looks means.
With one, the sidebar's ⋯ menu offers **Status light key**: a sheet that plays
each look as the light plays it, with its meaning and what triggers it, and
marks the looks the light shows now.

helm runs the command each time the sheet opens, writes the current `state` line
to its stdin, and reads one JSON object from its stdout (`IndicatorKey` in
`src/shared/indicator-key.ts`): the device's name, how many lights it has and a
label for each, and its entries. Each entry is `ambient` (held while it is so)
or `event` (a moment), with a `title`, a `look`, a `trigger`, and `frames`: the
light over time, one frame every `frameMs`, each the lights' colours as hex run
together. `active` lists the entries the light shows for the picture given. helm
knows no device, so the page only plays frames back: the program samples them
from the same code that drives the light, and the key cannot drift from it. A
command that fails, prints something else or runs past 30 s shows its error in
the sheet.

## The pipe

helm starts the program when it starts, and writes newline-delimited JSON to its
stdin. When the program ends, helm starts it again after a backoff that doubles
from 1 s to 60 s, and resets once a run has lasted 30 s. A program started
afresh is sent the whole picture at once. When helm shuts down, it sends
`stopping`, then closes stdin and ends the program.

Two kinds of line:

- **`state`**: the whole picture (`IndicatorState` in `src/host/indicator.ts`).
  Sent on start, on every change (taken a second after anything changes, and
  every 5 s), and again every 30 s when nothing has changed. That way a program
  can tell a quiet helm from a dead one: 60 s with no line means helm is gone.
- **`event`**: a moment worth a flourish. Most are derived by comparing one
  picture with the next. `landed`, `shipped` and `ci-failed` come from a
  session's lifecycle notice, carrying its `stage` and `text`.

```json
{"type":"state","v":1,"at":"…",
 "sessions":{"working":3,"listening":0,"idle":4,"waiting":0,"error":0,"parked":1},
 "needsYou":{"count":2,"asks":1,"held":1,"decisions":0,"ciFailed":0,
             "oldestAt":"…","newestAt":"…"},
 "update":"none","updateStalled":false,
 "quiet":{"demo":false,"lowBattery":null},
 "redMain":{"count":0,"claimed":0,"fixing":0,"unclaimedSince":null,"repos":[]},
 "quota":[{"profile":"~/.claude","window":"five_hour","used":0.42}],"quotaMax":0.42,
 "burn":0,"spareRuns":0,
 "keepAwake":{"on":true,"holding":true,"locked":false}}
{"type":"event","name":"landed","at":"…","sessionId":"…","text":"Change landed: #12","stage":"landed"}
```

| Field                                         | What it is                                                                                                                                                                                                                             |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sessions`                                    | sessions not archived, by status; `parked` counts those parked by the user or waiting on something of their own, apart from their status                                                                                               |
| `needsYou.count`                              | what waits on the user, counted as the page's tab counts it: `waitingCount`, folded asks counted once, unclaimed red mains. Not zeroed in a demo, and without the page's grace or quick-pass filters: a program hushes on `quiet.demo` |
| `needsYou.asks / held / decisions / ciFailed` | the same, by kind: questions, acts held for approval, pitches and plans, CI failures                                                                                                                                                   |
| `needsYou.oldestAt / newestAt`                | when the oldest and newest of them began to wait                                                                                                                                                                                       |
| `update`                                      | `none`, `offered`, `accepted`, `draining`, `restarting`                                                                                                                                                                                |
| `redMain`                                     | red mains from the red CI watch: how many, how many someone claimed or is fixing, since when the oldest unclaimed one has been red                                                                                                     |
| `quota`, `quotaMax`                           | each account window's share used, 0 to 1, and the highest                                                                                                                                                                              |
| `burn`                                        | sessions flagged for burning quota fast                                                                                                                                                                                                |
| `spareRuns`                                   | spare-quota runs going                                                                                                                                                                                                                 |
| `keepAwake`                                   | the user's switch, whether helm holds the Mac awake, whether the screen is locked                                                                                                                                                      |

Events: `needs-you`, `landed` (a change merged), `shipped` (a later stage:
deployed, active, or one of the user's), `ci-failed`, `red-main`,
`red-main-claimed`, `main-green`, `update-offered`, `burn`, `session-error`,
`spare-start`, `stopping`.

Fields and events a program does not know, it ignores. The picture grows by
adding, never by renaming.

## A program for a SidePulse LED strip

`scripts/sidepulse/adapter.ts` shows the pipe on a SidePulse Pro: eight LEDs in
a MacBook's SD slot. `scripts/sidepulse/LANGUAGE.md` holds the design.
`scripts/sidepulse/README.md` covers the device and how the adapter drives it.
`scripts/sidepulse/key.ts` is its key, played on SidePulse's own firmware
engine.
