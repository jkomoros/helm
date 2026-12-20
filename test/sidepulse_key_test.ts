/**
 * The SidePulse key (scripts/sidepulse/key.ts) covers what the strip can
 * show, so the page's Status light key cannot drift from the light.
 *
 * Why: the key is written beside the patterns, not derived from them line by
 * line. These tests catch the drift that matters: an event helm tells with no
 * entry, an entry whose sample does not show it, and a change in what helm
 * tells that changes the light with no entry saying so.
 */

import { assert, assertEquals } from "@std/assert";
import { INDICATOR_EVENTS } from "../src/host/indicator.ts";
import { EVENTS, PRIORITY } from "../scripts/sidepulse/adapter.ts";
import {
  activeKeys,
  buildKey,
  KEY,
  programMs,
  S,
} from "../scripts/sidepulse/key.ts";
import { baseline, type Snapshot } from "../scripts/sidepulse/patterns.ts";
import { findWasm } from "../scripts/sidepulse/engine.ts";
import { parseIndicatorKey } from "../src/shared/indicator-key.ts";

const NOW = Date.parse("2026-12-19T15:00:00Z");
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const view = { now: NOW };

Deno.test("every event helm tells, and every one the adapter plays, has an entry", () => {
  const ids = new Set(KEY.map((d) => d.id));
  for (const name of INDICATOR_EVENTS) {
    const played = EVENTS[name] ?? name;
    assert(PRIORITY.includes(played), `the adapter does not play ${name}`);
    assert(ids.has(`event:${played}`), `no key entry for ${name}`);
  }
  for (const name of PRIORITY) {
    // Events of a later picture (v1.1) helm does not tell yet need no entry.
    const told = (INDICATOR_EVENTS as readonly string[]).some((e) =>
      (EVENTS[e] ?? e) === name
    ) || name === "restart-up";
    if (told) {
      assert(ids.has(`event:${name}`), `no key entry for ${name}`);
    }
  }
});

Deno.test("each held look's sample shows it", () => {
  for (const d of KEY) {
    if (d.kind !== "ambient" || d.program) continue;
    assert(d.on(d.sample, d.view ?? view), `${d.id}: its sample is not on`);
  }
});

Deno.test("what changes the light changes what the key marks", () => {
  const waits = (count: number, oldest: number, newest = oldest) => ({
    count,
    asks: count,
    oldestAt: ago(oldest),
    newestAt: ago(newest),
  });
  const probes: [string, Snapshot][] = [
    ["none working", S({ sessions: { working: 0 } })],
    ["nine working", S({ sessions: { working: 9 } })],
    ["listening", S({ sessions: { listening: 1 } })],
    ["needs you", S({ needsYou: waits(1, 0) })],
    ["needs you, long", S({ needsYou: waits(2, 30) })],
    ["needs you, left", S({ needsYou: waits(2, 120, 90) })],
    ["quota", S({ quotaMax: 0.95 })],
    ["red, fresh", S({ redMain: { count: 1, unclaimedSince: ago(1) } })],
    ["red, old", S({ redMain: { count: 1, unclaimedSince: ago(40) } })],
    ["red, fixing", S({ redMain: { count: 1, claimed: 1, fixing: 1 } })],
    ["red, others", S({ redMain: { count: 1, claimed: 1, fixing: 0 } })],
    ["burn", S({ burn: 1 })],
    ["offered", S({ update: "offered" })],
    ["accepted", S({ update: "accepted" })],
    ["draining", S({ update: "draining" })],
    ["stalled", S({ update: "draining", updateStalled: true })],
    ["restarting", S({ update: "restarting" })],
    ["demo", S({ quiet: { demo: true, lowBattery: null } })],
    ["battery", S({ quiet: { demo: false, lowBattery: 10 } })],
    ["awake on", S({ keepAwake: { on: true, holding: true } })],
    ["spare runs", S({ spareRuns: 2 })],
  ];
  for (const base of [S(), S({ sessions: { working: 0 } })]) {
    const before = baseline(base, view);
    const marked = new Set(activeKeys(base, view));
    for (const [name, probe] of probes) {
      const changed = baseline(probe, view) !==
        before;
      const after = activeKeys(probe, view);
      const differs = after.length !== marked.size ||
        after.some((id) => !marked.has(id));
      if (changed) assert(differs, `${name} changes the light, not the key`);
    }
  }
  // Night is the adapter's own, from its clock.
  assert(activeKeys(S(), { now: NOW, night: true }).includes("night"));
});

Deno.test("a pass of a program is its lines' timings", () => {
  assertEquals(
    programMs(
      "#000000 500ms ease\n1:#FFFFFF 1100ms pulse 90ms;2:#000000 200ms\nrepeat",
    ),
    1690,
  );
});

const wasm = await findWasm().then((p) => Deno.readFile(p)).catch(() => null);

Deno.test({
  name: "the key, played on the firmware engine, is one the page can show",
  ignore: wasm === null,
  fn: () => {
    const key = parseIndicatorKey(buildKey(wasm!, S(), view));
    assertEquals(key.entries.length, KEY.length);
    assertEquals(key.active, ["working"]);
    for (const e of key.entries) assert(e.frames.length > 0, e.id);
    const flipped = buildKey(wasm!, null, view, true);
    assertEquals(flipped.labels?.[7], "you");
    assertEquals(flipped.active, []);
  },
});

Deno.test("the ⋯ menu offers the Status light key only where there is one", async () => {
  const { headerMenu } = await import("../src/client/menu.ts");
  const base = {
    claimsWaiting: 0,
    sounds: true,
    openClaims: () => {},
    toggleSounds: () => {},
    copyLink: () => {},
    showShortcuts: () => {},
  };
  const labels = (menu: ReturnType<typeof headerMenu>) =>
    menu.flatMap((item) => item.kind === "action" ? [item.label] : []);
  assert(!labels(headerMenu(base)).includes("Status light key"));
  let opened = 0;
  const menu = headerMenu({ ...base, openIndicatorKey: () => opened++ });
  const item = menu.find((one) =>
    one.kind === "action" && one.label === "Status light key"
  );
  assert(item && item.kind === "action");
  item.run();
  assertEquals(opened, 1);
});
