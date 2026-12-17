// When a usage limit stops more than a few sessions on one account, an
// agent proposes the order they resume in; the user's own order wins, and
// the order survives a restart (docs/limit-stop.md).
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { RESUME_MARGIN_MS } from "../src/host/limit-stop.ts";
import { parseRanking } from "../src/host/resume-rank.ts";
import { Store } from "../src/host/store.ts";
import { resumeQueue } from "../src/client/usage.ts";
import { claudeEvents } from "./fake-driver.ts";
import { rig, settle } from "./bus-rig.ts";

type Rig = Awaited<ReturnType<typeof rig>>;

const MIN = 60_000;
const HOUR = 3_600_000;
const SPARE = "~/.claude-spare";

const rankers = (r: Rig) =>
  r.host.listSessions().filter((s) =>
    s.role === "claims" && s.title.startsWith("Resume order")
  );

function limitStop(r: Rig, id: string, resetsAt: number) {
  r.driver.emit(id, {
    type: "result",
    subtype: "success",
    is_error: true,
    result: `Claude AI usage limit reached|${resetsAt / 1000}`,
  });
}

/** `count` sessions on the default account, stopped a minute apart. */
async function stopped(r: Rig, count: number) {
  const ids: string[] = [];
  for (let i = 0; i < count; i++) ids.push(await r.start(`task ${i}`));
  const reset = r.clock.now + HOUR;
  for (const id of ids) {
    limitStop(r, id, reset);
    await settle();
    r.clock.now += MIN;
  }
  return { ids, due: reset + RESUME_MARGIN_MS };
}

async function tick(r: Rig) {
  await r.host.waitWatch.tick();
  for (let i = 0; i < 5; i++) await settle();
}

const order = (r: Rig) =>
  resumeQueue(r.host.listSessions(), "~/.claude", r.clock.now)!;

async function answer(r: Rig, ranker: string, ranking: unknown) {
  r.driver.emit(ranker, claudeEvents.result(JSON.stringify(ranking)));
  await tick(r);
}

Deno.test("the ranker's answer is read: known ids once, the rest after", () => {
  assertEquals(
    parseRanking(
      'Here: {"order":[{"id":"c","reason":"unblocks b"},{"id":"x"},"a","c"]}',
      ["a", "b", "c"],
    ),
    { order: ["c", "a", "b"], reasons: { c: "unblocks b" } },
  );
  assertEquals(parseRanking("no idea", ["a"]), null);
  assertEquals(parseRanking('{"order":[]}', ["a"]), null);
});

Deno.test("more than three queued: one ranker, on an account not blocked; its order and reasons apply", async () => {
  const r = await rig({ profiles: ["~/.claude", SPARE] });
  const { ids, due } = await stopped(r, 5);
  for (const id of ids) {
    assertEquals(
      r.host.listSessions().find((s) => s.id === id)!.profile,
      "~/.claude",
    );
  }
  await r.execute({
    kind: "prompt",
    sessionId: ids[2],
    text: "ship this today",
  })
    .then(() => settle());
  // Speaking to it resumed it; stop it again.
  limitStop(r, ids[2], due - RESUME_MARGIN_MS);
  await settle();
  // Not while the stops are still coming.
  await tick(r);
  assertEquals(rankers(r).length, 0);
  r.clock.now += 2 * MIN;
  await tick(r);
  await tick(r);
  const [ranker] = rankers(r);
  assertEquals(rankers(r).length, 1);
  assert(ranker.archived, "kept out of the sidebar");
  assertEquals(ranker.profile, SPARE);
  const prompt =
    (r.host.eventsAfter(ranker.id, 0).find((e) => e.kind === "helm.prompt")!
      .native as { text: string }).text;
  assertStringIncludes(prompt, "task 4");
  assertStringIncludes(prompt, "the user said: ship this today");
  assertEquals(order(r).ranked, false);
  await answer(r, ranker.id, {
    order: [
      { id: ids[2], reason: "The user wants it shipped today" },
      { id: ids[4], reason: "Close to done" },
    ],
  });
  const queue = order(r);
  assert(queue.ranked);
  assertEquals(queue.rows.map((row) => row.id), [
    ids[2],
    ids[4],
    ids[0],
    ids[1],
    ids[3],
  ]);
  assertEquals(queue.rows[0].reason, "The user wants it shipped today");
  assertEquals(queue.rows[2].reason, null);
  // One per queue: no second one.
  r.clock.now += 10 * MIN;
  await tick(r);
  assertEquals(rankers(r).length, 1);
  // At the reset the ranked two go first.
  const prompts = (id: string) =>
    r.driver.calls.filter((call) => call.method === "prompt" && call.id === id)
      .length;
  const before = ids.map(prompts);
  r.clock.now = due;
  await tick(r);
  assertEquals(ids.map((id, i) => prompts(id) - before[i]), [0, 0, 1, 0, 1]);
  await r.host.stop();
});

Deno.test("three or fewer queued: no ranker", async () => {
  const r = await rig({ profiles: ["~/.claude", SPARE] });
  await stopped(r, 3);
  r.clock.now += 5 * MIN;
  await tick(r);
  assertEquals(rankers(r).length, 0);
  await r.host.stop();
});

Deno.test("no ranker when every account is blocked", async () => {
  const r = await rig();
  await stopped(r, 5);
  r.clock.now += 5 * MIN;
  await tick(r);
  assertEquals(rankers(r).length, 0);
  await r.host.stop();
});

Deno.test("the user's order wins over the ranker's, and both survive a restart", async () => {
  const clock = { now: Date.parse("2026-01-01T00:00:00Z") };
  const store = new Store(":memory:", () => new Date(clock.now));
  const r = await rig({ store, profiles: ["~/.claude", SPARE] });
  const { ids } = await stopped(r, 5);
  r.clock.now += 2 * MIN;
  await tick(r);
  const [ranker] = rankers(r);
  assert(ranker);
  // The user moves one before the ranker answers.
  const moved = await r.execute({
    kind: "wait",
    sessionId: ids[3],
    action: "first",
  });
  assertEquals(moved.status, "succeeded");
  await answer(r, ranker.id, {
    order: [...ids].reverse().map((id) => ({ id, reason: `why ${id}` })),
  });
  const hand = [ids[3], ids[0], ids[1], ids[2], ids[4]];
  assertEquals(order(r).rows.map((row) => row.id), hand);
  assertEquals(order(r).ranked, false);
  assertEquals(order(r).rows[0].reason, `why ${ids[3]}`);
  const now = r.clock.now;
  await r.host.stop();

  const again = await rig({ store, profiles: ["~/.claude", SPARE] });
  again.clock.now = now;
  await tick(again);
  assertEquals(order(again).rows.map((row) => row.id), hand);
  assertEquals(rankers(again).length, 1, "not ranked again");
  await again.host.stop();
});

Deno.test("a ranked order survives a restart", async () => {
  const clock = { now: Date.parse("2026-01-01T00:00:00Z") };
  const store = new Store(":memory:", () => new Date(clock.now));
  const r = await rig({ store, profiles: ["~/.claude", SPARE] });
  const { ids } = await stopped(r, 4);
  r.clock.now += 2 * MIN;
  await tick(r);
  const [ranker] = rankers(r);
  await answer(r, ranker.id, { order: [ids[3], ids[1]] });
  const ranked = [ids[3], ids[1], ids[0], ids[2]];
  assertEquals(order(r).rows.map((row) => row.id), ranked);
  const now = r.clock.now;
  await r.host.stop();
  const again = await rig({ store, profiles: ["~/.claude", SPARE] });
  again.clock.now = now;
  await tick(again);
  assertEquals(order(again).rows.map((row) => row.id), ranked);
  assert(order(again).ranked);
  await again.host.stop();
});
