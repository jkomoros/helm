// A scripted walk through helm's states and events, as the demo plays it.
import {
  baseline,
  flourish,
  type IndicatorEvent,
  type IndicatorState,
  SAMPLE,
} from "./patterns.ts";

export type Scene = { title: string; why: string; program: string; ms: number };

const S = (over: Partial<IndicatorState>): IndicatorState => ({
  ...SAMPLE,
  ...over,
});

function hold(title: string, why: string, s: IndicatorState, ms = 7000): Scene {
  return { title, why, program: baseline(s), ms };
}
function event(
  title: string,
  why: string,
  e: IndicatorEvent,
  after: IndicatorState,
): Scene[] {
  const f = flourish(e, after);
  return [
    { title, why, program: f.program, ms: f.ms + 200 },
    {
      title: `${title}, then`,
      why: "settles into the baseline",
      program: baseline(after),
      ms: 3500,
    },
  ];
}

const idle = S({ sessions: { working: 0, idle: 5, parked: 0 } });
const busy = S({ sessions: { working: 5, idle: 2, parked: 1 } });
const waiting = S({ needsYou: { count: 1 } });

export const TOUR: Scene[] = [
  hold("At rest", "nothing working: one slow indigo breath mid-strip", idle),
  hold(
    "Three working",
    "a sea-glass wave runs across one LED per working session",
    SAMPLE,
  ),
  hold(
    "Five working, one parked",
    "wider tide, shorter rests: it breathes faster when busy",
    busy,
  ),
  ...event(
    "Something needs you",
    "a coral comet walks up the strip and stays as the beacon",
    "needs-you",
    waiting,
  ),
  hold(
    "Three things need you",
    "the beacon breathes twice as often",
    S({ needsYou: { count: 3 } }),
  ),
  ...event(
    "A PR landed",
    "a green bloom from the centre with a few white sparks",
    "landed",
    SAMPLE,
  ),
  hold(
    "Dreaming",
    "a spare-quota run braids lavender into the tide",
    S({ dreaming: true }),
  ),
  hold(
    "Quota running low",
    "the tide warms from sea glass toward amber",
    S({ quotaUsed: 0.95 }),
  ),
  ...event(
    "Burn alert",
    "an ember flickers at the status end",
    "burn",
    S({ burn: true }),
  ),
  ...event(
    "Update ready",
    "a gold glint runs to the status end and rests there",
    "update-offered",
    S({ update: "offered" }),
  ),
  hold(
    "Draining for a restart",
    "the gold breathes, waiting on sessions to finish",
    S({ update: "draining", sessions: { working: 1, idle: 6, parked: 1 } }),
  ),
  ...event(
    "Main went red",
    "three slow red swells, then the tide itself runs red",
    "red-main",
    S({ redMain: true }),
  ),
  ...event("Main is green again", "one clean green wash", "main-green", SAMPLE),
  hold(
    "Quiet mode",
    "a demo is on: everything dims, the beacon stands down",
    S({ quiet: true, needsYou: { count: 2 } }),
  ),
];
