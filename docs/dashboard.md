# The dashboard

## Why

The user watches helm from a phone, or a foldable opened out to tablet size,
and wanted one page that says at a glance what is going on: what waits on
them across every session, what is at work and how far it has got, what
landed or answered lately, and whether the machine and quota are healthy.
The session list answers those one session at a time; the dashboard answers
them together.

## Opening it

- The tiles icon in the sidebar header, or `g d` on a keyboard.
- The address `#/dashboard`: bookmark it, or add it to the Home Screen.
- helm never switches to it by itself, whatever the screen size.

While it shows, the page asks the browser to keep the screen on (the Screen
Wake Lock API) and asks again whenever the page comes back into view. The
header says "Screen on", or "Screen may sleep" when the browser cannot or
will not (the API needs a secure page: helm over `https`, or `localhost`).

## What it shows

Panels flow into as many columns as fit: one on a phone, two or three on a
tablet.

- **Needs you**: the same items as the sidebar's Needs you, drawn by the same
  code. Where an item has cards to answer (Approve, Done, a reply, a held
  act, usage credits, a draft to send, archive), **Answer** unfolds them in
  place. A pitch or plan opens its session, where its overview holds it.
- **Working now**: every live session in a turn or running something, with
  its newest step, its todo progress ("3/7") and how long its turn has run.
  The step comes from `SessionPhase.turn`, which the host folds from the
  same events as the overview's Progress section (`turnGlance` in
  `src/host/overview.ts`).
- **Waiting on others**: the sidebar's list, unfolded.
- **Lately**: sessions that, in the last 24 hours, landed, shipped, broke CI
  or said something unread, newest first, at most eight.
- **Machine and quota**: the sidebar's foot (remote CPU, the CPU line,
  keep-awake, usage), and above the panels the banners that matter now:
  quiet, an update, the checkout, a red main.

The page lives in `src/client/dashboard-view.ts`; `HelmApp.#dashboard` hands
it the page's state.
