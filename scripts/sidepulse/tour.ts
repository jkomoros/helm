// A scripted walk through helm's states and events, as the demo plays it.
// LANGUAGE.md is the design each scene shows.
import {
  baseline,
  type EventName,
  flourish,
  SAMPLE,
  type Snapshot,
  type View,
} from "./patterns.ts";

export type Scene = { title: string; why: string; program: string; ms: number };

// A fixed clock, so ages ("waiting 20 minutes") are reproducible.
const NOW = Date.parse("2026-12-19T15:00:00Z");
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const view: View = { now: NOW };

type Over = Omit<Partial<Snapshot>, "sessions" | "needsYou" | "redMain"> & {
  sessions?: Partial<Snapshot["sessions"]>;
  needsYou?: Partial<Snapshot["needsYou"]>;
  redMain?: Partial<Snapshot["redMain"]>;
};
const S = (over: Over): Snapshot => ({
  ...SAMPLE,
  ...over,
  sessions: { ...SAMPLE.sessions, ...over.sessions },
  needsYou: { ...SAMPLE.needsYou, ...over.needsYou },
  redMain: { ...SAMPLE.redMain, ...over.redMain },
});
const waits = (count: number, oldest: number, newest = oldest) => ({
  count,
  asks: count,
  oldestAt: ago(oldest),
  newestAt: ago(newest),
});

function hold(
  title: string,
  why: string,
  s: Snapshot,
  ms = 7000,
  v: View = view,
): Scene {
  return { title, why, program: baseline(s, v), ms };
}
function event(
  title: string,
  why: string,
  e: EventName,
  after: Snapshot,
  n = 1,
): Scene[] {
  const f = flourish(e, after, view, n);
  return [
    { title, why, program: f.program, ms: f.ms + 200 },
    {
      title: `${title}, then`,
      why: "settles into the baseline",
      program: baseline(after, view),
      ms: 3500,
    },
  ];
}

const idle = S({ sessions: { working: 0, idle: 5, parked: 0 } });
const busy = S({ sessions: { working: 5, idle: 2, listening: 1 } });

export const TOUR: Scene[] = [
  hold("At rest", "nothing working: one slow indigo breath mid-strip", idle),
  hold(
    "Three working",
    "a sea-glass wave runs across one LED per working session",
    SAMPLE,
  ),
  hold(
    "Five working, one listening",
    "wider tide, shorter rests; the listening one joins the wave faintly",
    busy,
  ),
  hold(
    "Two of them are spare-quota runs",
    "lavender LEDs are spare quota at work, after your own",
    S({ sessions: { working: 4, spare: 2 }, spareRuns: 1 }),
  ),
  ...event(
    "Something needs you",
    "a coral comet walks up the strip and stays as the beacon",
    "needs-you",
    S({ needsYou: waits(1, 0) }),
  ),
  hold(
    "Three things need you",
    "the beacon flashes in groups of three, like a lighthouse",
    S({ needsYou: waits(3, 1) }),
  ),
  hold(
    "Waiting twenty minutes",
    "the beacon has risen: brighter, quicker flashes",
    S({ needsYou: waits(2, 20) }),
  ),
  hold(
    "Left for over an hour",
    "it settles: still there, no longer pressing",
    S({ needsYou: waits(2, 90, 75) }),
  ),
  ...event(
    "CI broke on a change",
    "a rust stumble in the tide steps up to the beacon",
    "ci-failed",
    S({ needsYou: { ...waits(1, 0), asks: 0, ciFailed: 1 } }),
  ),
  ...event(
    "Two PRs landed",
    "a green bloom from the centre, a spark per PR",
    "landed",
    SAMPLE,
    2,
  ),
  ...event(
    "A change shipped",
    "a green streak runs away from you, off the sky end",
    "shipped",
    SAMPLE,
  ),
  ...event(
    "An answer you asked for",
    "a pale blue sparkle by the beacon, which then glows softly",
    "answered",
    S({ answers: 1 }),
  ),
  hold(
    "Quota projected to run out",
    "the tide warms from sea glass toward amber",
    S({ quotaPressure: 0.97, quotaMax: 0.8 }),
  ),
  ...event(
    "A usage limit pauses two",
    "frost: the tide stills and cools to amber",
    "limit-paused",
    S({
      sessions: { working: 1, limitPaused: 2 },
      blocked: 1,
    }),
  ),
  ...event(
    "The limit lifts",
    "thaw: sea glass washes back",
    "limit-lifted",
    S({ sessions: { working: 3 } }),
  ),
  ...event(
    "Burn alert",
    "an ember flickers at the sky end, and the beacon counts it",
    "burn",
    S({ burn: 1, needsYou: { ...waits(1, 0), asks: 0 } }),
  ),
  ...event(
    "Update ready",
    "a gold glint runs to the sky end and rests there",
    "update-offered",
    S({ update: "offered" }),
  ),
  hold(
    "Draining for a restart",
    "the gold breathes, waiting on sessions to finish",
    S({ update: "draining", sessions: { working: 1, idle: 6 } }),
  ),
  ...event(
    "Main went red",
    "three slow red swells, then the tide itself runs red",
    "red-main",
    S({ redMain: { count: 1, claimed: 0, unclaimedSince: ago(0) } }),
  ),
  ...event(
    "You took the fix",
    "the sky's red breathes toward sea glass: being mended",
    "red-main-claimed",
    S({ redMain: { count: 1, claimed: 1, fixing: 1 } }),
  ),
  hold(
    "Someone else has it",
    "a still, dim red at the sky end: known, handled",
    S({ redMain: { count: 1, claimed: 1, fixing: 0 } }),
  ),
  ...event("Main is green again", "one clean green wash", "main-green", SAMPLE),
  hold(
    "Everything at once",
    "red main on the wave, an update in the rest, three waiting, six working",
    S({
      sessions: { working: 6, spare: 1 },
      needsYou: waits(3, 5),
      redMain: { count: 1, claimed: 0, unclaimedSince: ago(30) },
      update: "offered",
      quotaPressure: 0.9,
    }),
  ),
  hold(
    "Night",
    "after hours: dimmer, slower, the same language",
    S({ needsYou: waits(1, 3) }),
    7000,
    { now: NOW, night: true },
  ),
  hold(
    "Quiet for a demo",
    "one faint still light: helm is alive and hushed",
    S({ quiet: { demo: true, lowBattery: null }, needsYou: waits(2, 3) }),
  ),
];
