// "Pause at reset" on the page: the resets a row's menu offers, the item
// that clears one, and what the row says while it stands and once it held.
import { assert, assertEquals } from "@std/assert";
import {
  pauseAtResetItems,
  resetChoices,
  resetMark,
  untilLabel,
} from "../src/client/reset-mark.ts";
import { advancedChips } from "../src/client/advanced-summary.ts";

const HOUR = 3_600_000;
const NOW = Date.parse("2026-12-18T09:00:00Z");
const clock = (ms: number) => `${(ms - NOW) / HOUR}h`;

function limit(window: string, resetsAt: number) {
  return {
    profile: "~/a",
    window,
    status: "allowed",
    utilization: 0.4,
    resetsAt: resetsAt / 1000,
    updatedAt: "",
  };
}

const root = {
  parentId: null,
  archived: false,
  role: null,
  teamId: null,
  deadline: null,
};

Deno.test("the menu offers each window's next reset, soonest first, and sets it", () => {
  const choices = resetChoices(
    [limit("seven_day", NOW + 40 * HOUR), limit("five_hour", NOW + 2 * HOUR)],
    "~/a",
    NOW,
  );
  assertEquals(choices.map((each) => each.window), ["five_hour", "seven_day"]);
  const set: (string | null)[] = [];
  const items = pauseAtResetItems(root, choices, clock, (w) => set.push(w));
  assertEquals(items.length, 1);
  const menu = items[0];
  assert(menu.kind === "submenu");
  assertEquals(menu.label, "Pause when quota resets");
  assertEquals(
    menu.items.map((each) => each.kind === "action" ? each.label : ""),
    ["5-hour reset · 2h", "Weekly reset · 40h"],
  );
  const weekly = menu.items[1];
  assert(weekly.kind === "action");
  weekly.run();
  assertEquals(set, ["seven_day"]);
});

Deno.test("a standing one offers Keep going; a child, a team member, or no figures offer nothing to set", () => {
  const marked = {
    ...root,
    deadline: {
      at: NOW + 2 * HOUR,
      reset: { window: "five_hour" as const, leadMs: 0 },
    },
  };
  const set: (string | null)[] = [];
  const items = pauseAtResetItems(marked, [], clock, (w) => set.push(w));
  assert(items[0].kind === "action");
  assertEquals(items[0].label, "Keep going after the reset");
  items[0].run();
  assertEquals(set, [null]);
  assertEquals(
    pauseAtResetItems({ ...root, parentId: "p" }, [], clock, () => {}),
    [],
  );
  assertEquals(
    pauseAtResetItems({ ...root, teamId: "t" }, [], clock, () => {}),
    [],
  );
  const none = pauseAtResetItems(root, [], clock, () => {});
  assert(none[0].kind === "action" && none[0].disabled);
});

Deno.test("the row says how long until the reset, then that it paused there", () => {
  const deadline = {
    at: NOW + 72 * 60_000,
    reset: { window: "five_hour" as const, leadMs: 0 },
  };
  assertEquals(
    resetMark({ ...root, deadline }, NOW, clock)?.text,
    "until reset · 1 h 12 m",
  );
  const held = resetMark(
    { ...root, deadline: { ...deadline, firedAt: deadline.at } },
    NOW,
    clock,
  );
  assertEquals(held?.text, "paused at reset");
  assertEquals(held?.held, true);
  // A fixed deadline, or a team member's, is said elsewhere.
  assertEquals(
    resetMark({ ...root, deadline: { at: NOW + HOUR } }, NOW, clock),
    null,
  );
  assertEquals(resetMark({ ...root, teamId: "t", deadline }, NOW, clock), null);
  assertEquals(untilLabel(NOW + 40 * 60_000, NOW), "40 m");
  assertEquals(untilLabel(NOW + 3 * HOUR, NOW), "3 h");
});

Deno.test("the form's ticked Pause at reset shows while Advanced is folded", () => {
  const provider = {
    id: "claude",
    modes: [],
    defaultMode: "auto",
    sandbox: false,
  } as unknown as Parameters<typeof advancedChips>[0]["provider"];
  const chips = advancedChips({
    template: null,
    provider,
    profile: "~/a",
    autoProfile: "~/a",
    models: [],
    model: undefined,
    mode: undefined,
    sandbox: undefined,
    defaultSandbox: false,
    instructions: undefined,
    untilReset: true,
  });
  assertEquals(chips.map((chip) => chip.label), ["Pauses at reset"]);
});
