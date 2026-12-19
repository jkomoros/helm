// Sessions a usage limit paused resume a few at a time once it lifts, the
// user's own first and the oldest stop first, and not while the account is
// on pace to hit its limit again (docs/limit-stop.md).
import { assert, assertEquals } from "@std/assert";
import type { InputOrigin } from "../src/host/types.ts";
import { RESUME_MARGIN_MS } from "../src/host/limit-stop.ts";
import {
  admitCount,
  DEFAULT_LIMIT_RESUME,
  orderQueue,
} from "../src/host/resume-queue.ts";
import { limitResumeConfig } from "../src/config.ts";
import { waitLine } from "../src/client/attention.ts";
import { resumeQueue } from "../src/shared/usage.ts";
import { rig, settle } from "./bus-rig.ts";

type Rig = Awaited<ReturnType<typeof rig>>;

const MIN = 60_000;
const HOUR = 3_600_000;

const record = (r: Rig, id: string) =>
  r.host.listSessions().find((s) => s.id === id)!;

const woken = (r: Rig, id: string) =>
  r.driver.calls.filter((call) =>
    call.method === "prompt" && call.id === id &&
    (call.input.origin as InputOrigin).kind === "system"
  ).length;

function limitStop(r: Rig, id: string, resetsAt: number) {
  r.driver.emit(id, {
    type: "result",
    subtype: "success",
    is_error: true,
    result: `Claude AI usage limit reached|${resetsAt / 1000}`,
  });
}

/** Five sessions stopped a minute apart: a sub-agent first, then four. */
async function stopped(r: Rig) {
  const lead = await r.start("lead");
  const child = await r.spawn(lead);
  const own = [lead];
  for (let i = 0; i < 3; i++) own.push(await r.start(`own ${i}`));
  const reset = r.clock.now + HOUR;
  for (const id of [child, ...own]) {
    limitStop(r, id, reset);
    await settle();
    r.clock.now += MIN;
  }
  for (const id of [child, ...own]) assert(record(r, id).wait?.limit);
  return { child, own, due: reset + RESUME_MARGIN_MS };
}

async function tick(r: Rig) {
  await r.host.waitWatch.tick();
  await settle();
}

Deno.test("the order: the user's own order, then their own sessions, then the oldest stop", () => {
  const q = (sessionId: string, topLevel: boolean, pausedAt: number) => ({
    sessionId,
    profile: "p",
    topLevel,
    pausedAt,
  });
  const queue = [q("a", false, 1), q("b", true, 3), q("c", true, 2)];
  assertEquals(orderQueue(queue).map((e) => e.sessionId), ["c", "b", "a"]);
  assertEquals(
    orderQueue(queue, ["a"]).map((e) => e.sessionId),
    ["a", "c", "b"],
  );
});

Deno.test("how many go: the free slots, one more after the spacing, none held", () => {
  const config = DEFAULT_LIMIT_RESUME;
  assertEquals(
    admitCount(5, { working: 0, lastAt: null }, false, 0, config),
    2,
  );
  assertEquals(admitCount(5, { working: 2, lastAt: 0 }, false, MIN, config), 0);
  assertEquals(
    admitCount(5, { working: 2, lastAt: 0 }, false, 3 * MIN, config),
    1,
  );
  assertEquals(admitCount(5, { working: 1, lastAt: 0 }, false, MIN, config), 1);
  assertEquals(
    admitCount(1, { working: 0, lastAt: null }, false, 0, config),
    1,
  );
  assertEquals(admitCount(5, { working: 0, lastAt: null }, true, 0, config), 0);
  assertEquals(limitResumeConfig(undefined), DEFAULT_LIMIT_RESUME);
  assertEquals(limitResumeConfig({ concurrent: 3, spacingMinutes: -1 }), {
    ...DEFAULT_LIMIT_RESUME,
    concurrent: 3,
    spacingMinutes: 3,
  });
});

Deno.test("at the reset only two resume, the user's oldest first; the rest are queued", async () => {
  const r = await rig();
  const { child, own, due } = await stopped(r);
  r.clock.now = due;
  await tick(r);
  assertEquals(own.map((id) => woken(r, id)), [1, 1, 0, 0]);
  assertEquals(woken(r, child), 0);
  // The rest show their place; the sub-agent is last.
  const places = [own[2], own[3], child].map((id) =>
    record(r, id).wait?.limit?.queued?.position
  );
  assertEquals(places, [1, 2, 3]);
  assertEquals(
    waitLine(record(r, own[2]).wait!, due),
    "Paused by usage limit · queued #1",
  );

  // A resumed one ends its turn: the next goes.
  r.finish(own[0], "carried on");
  await settle();
  await tick(r);
  assertEquals(woken(r, own[2]), 1);
  assertEquals(woken(r, own[3]), 0);
  // Neither of the two working ends its turn, but the spacing passes.
  r.clock.now += 3 * MIN;
  await tick(r);
  assertEquals(woken(r, own[3]), 1);
  assertEquals(woken(r, child), 0);
  r.clock.now += 3 * MIN;
  await tick(r);
  assertEquals(woken(r, child), 1);
  await r.host.stop();
});

Deno.test("an account on pace to hit its 5-hour limit holds the queue; a message from the user still resumes one", async () => {
  const r = await rig();
  const { own, child, due } = await stopped(r);
  // The new window climbs fast over the 50 minutes up to the resume.
  for (let minute = 50; minute >= 0; minute -= 10) {
    r.clock.now = due - minute * MIN;
    r.store.writeLimit({
      profile: "~/.claude",
      window: "five_hour",
      status: "allowed",
      utilization: 0.7 - minute / 100,
      resetsAt: (due + 4 * HOUR) / 1000,
    });
  }
  r.clock.now = due;
  await tick(r);
  for (const id of [...own, child]) assertEquals(woken(r, id), 0);
  const queued = record(r, own[0]).wait?.limit?.queued;
  assertEquals(queued?.position, 1);
  assert(queued?.held);
  assertEquals(
    waitLine(record(r, own[0]).wait!, due),
    "Paused by usage limit · queued #1 · held",
  );
  // The user speaks to one: it resumes at once.
  const told = await r.execute({
    kind: "prompt",
    sessionId: own[3],
    text: "go",
  });
  assertEquals(told.status, "succeeded", JSON.stringify(told));
  await settle();
  assertEquals(record(r, own[3]).wait, undefined);
  // Once the pace eases, the queue moves.
  r.clock.now += 10 * MIN;
  r.store.writeLimit({
    profile: "~/.claude",
    window: "five_hour",
    status: "allowed",
    utilization: 0.7,
    resetsAt: (due + 4 * HOUR) / 1000,
  });
  r.clock.now += 50 * MIN;
  r.store.writeLimit({
    profile: "~/.claude",
    window: "five_hour",
    status: "allowed",
    utilization: 0.7,
    resetsAt: (due + 4 * HOUR) / 1000,
  });
  await tick(r);
  assertEquals(woken(r, own[0]), 1);
  await r.host.stop();
});

Deno.test("the user reorders an account's queue, and skips one; the page lists it in order", async () => {
  const r = await rig();
  const { child, own, due } = await stopped(r);
  const order = () =>
    resumeQueue(r.host.listSessions(), "~/.claude", due - HOUR)!.rows.map(
      (row) => row.id,
    );
  assertEquals(order(), [...own, child]);
  assertEquals(
    resumeQueue(r.host.listSessions(), "~/.claude", due - HOUR)!.head.split(
      " · ",
    )[1],
    "5 sessions",
  );
  const move = (id: string, action: string) =>
    r.execute({ kind: "wait", sessionId: id, action });
  assertEquals((await move(child, "first")).status, "succeeded");
  assertEquals((await move(own[3], "up")).status, "succeeded");
  assertEquals(order(), [child, own[0], own[1], own[3], own[2]]);
  // Don't resume takes one out.
  await move(own[0], "stop");
  assertEquals(order(), [child, own[1], own[3], own[2]]);
  r.clock.now = due;
  await tick(r);
  assertEquals([child, own[1], own[3]].map((id) => woken(r, id)), [1, 1, 0]);
  assertEquals(woken(r, own[0]), 0);
  const queue = resumeQueue(r.host.listSessions(), "~/.claude", due)!;
  assertEquals(queue.head, "Resuming · 2 queued");
  assertEquals(queue.rows.map((row) => row.queued?.position), [1, 2]);
  assertEquals(resumeQueue(r.host.listSessions(), "~/.other", due), null);
  await r.host.stop();
});
