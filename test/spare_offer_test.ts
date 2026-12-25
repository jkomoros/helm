// The spare-quota offer (docs/spare-quota.md §3½) and a team's quota pace
// (docs/session-groups.md §4): an offer appears for an everyday account
// with spare early enough, its picks fit the budget, Start these starts
// exactly the ticked dreams pinned to that account, Not now and Don't
// offer hold it, and nothing is offered with the switch on or for a
// reserve account.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import type { Command, ProfileLimit } from "../src/host/types.ts";
import type { Dream } from "../src/host/dreams.ts";
import {
  costOf,
  offerLine,
  offerOf,
  offerSpare,
  offerWorthy,
  unitCost,
} from "../src/host/spare-offer.ts";
import type { SpareRun } from "../src/host/spare-run.ts";
import type { Spare } from "../src/host/spare.ts";
import { paceOf, paceToTell, type QuotaTarget } from "../src/host/teams.ts";
import { claudeEvents, FakeDriver } from "./fake-driver.ts";
import { tempRepo } from "./git-repo.ts";
import { settle } from "./bus-rig.ts";

const HOUR = 3_600_000;
const NOW = Date.parse("2026-12-18T09:00:00Z");

function dream(over: Partial<Dream> = {}): Dream {
  return {
    id: over.title ?? "d",
    title: "d",
    body: "",
    repo: "/x",
    kind: "build",
    size: "S",
    risk: "safe",
    status: "open",
    rank: 1,
    source: "user",
    pr: null,
    note: null,
    createdAt: "",
    updatedAt: "",
    ...over,
  };
}

function spare(over: Partial<Spare> = {}): Spare {
  return {
    profile: "~/.claude-b",
    window: "seven_day",
    spendable: 0.2,
    resetsAt: NOW + 5.5 * HOUR,
    cutoff: NOW + 5 * HOUR,
    ...over,
  };
}

Deno.test("an offer's picks fit the budget and the time, in the backlog's order", () => {
  const offer = offerOf(
    spare(),
    "claude",
    [
      dream({ title: "M first", size: "M" }), // 8%
      dream({ title: "L too big", size: "L" }), // 20%: over what is left
      dream({ title: "S one", size: "S" }), // 3%
      dream({ title: "M two", size: "M" }), // 8%
      dream({ title: "S two", size: "S" }), // 3%: over by then
    ],
    [],
    NOW,
    "none",
  );
  assertEquals(offer.picks.map((item) => item.title), [
    "M first",
    "S one",
    "M two",
  ]);
  assertEquals(offer.more.map((item) => item.title), ["L too big", "S two"]);
  assert(offer.picks.reduce((sum, item) => sum + item.cost, 0) <= 0.2);
  assertEquals(offer.empty, null);
  assertEquals(
    offerLine(offer, "claude-b", "1p"),
    "Spare quota: claude-b · ~20% until 1p · 3 suggestions",
  );

  // An L needs four hours; with less, it is not offered at all.
  const late = offerOf(
    spare({ cutoff: NOW + 3 * HOUR, spendable: 0.5 }),
    "claude",
    [dream({ title: "L", size: "L" })],
    [],
    NOW,
    "none",
  );
  assertEquals([late.picks.length, late.more.length], [0, 0]);
  assertStringIncludes(late.empty!, "more time");
  // Never an L on a 5-hour window.
  assertEquals(
    costOf({ size: "L", status: "open" }, "five_hour", null) > 1,
    true,
  );
  // Nothing to take: the reason given.
  assertEquals(
    offerOf(spare(), "claude", [], [], NOW, "No dream fits.").empty,
    "No dream fits.",
  );
});

Deno.test("sizes come from history once there are three runs", () => {
  const run = (used: number, sizes: string[]): SpareRun => ({
    id: "r",
    rootId: "x",
    profile: "~/.claude-b",
    provider: "claude",
    window: "seven_day",
    budget: 0.3,
    startUtilization: 0.4,
    cutoff: 0,
    resetsAt: 0,
    startedAt: 0,
    startedBy: "local",
    wrappedAt: null,
    endedAt: 1,
    endReason: "reset",
    endUtilization: 0.4 + used,
    items: sizes.map((size) => ({
      id: "i",
      title: "i",
      size,
      kind: "build",
      status: "ready",
    })),
  });
  assertEquals(unitCost([run(0.02, ["S"])], "claude", "seven_day"), null);
  const unit = unitCost(
    [run(0.02, ["S"]), run(0.07, ["M"]), run(0.05, ["S", "S"])],
    "claude",
    "seven_day",
  )!;
  // 0.02, 0.028, 0.025 a unit: the median.
  assert(Math.abs(unit - 0.025) < 1e-9);
  assert(
    Math.abs(
      costOf({ size: "M", status: "open" }, "seven_day", unit) - 0.0625,
    ) <
      1e-9,
  );
});

Deno.test("an offer needs two hours before the cutoff, and holds to one once shown; the week wins", () => {
  assert(offerWorthy(spare({ cutoff: NOW + 2 * HOUR }), NOW, false));
  assert(!offerWorthy(spare({ cutoff: NOW + 1.5 * HOUR }), NOW, false));
  assert(offerWorthy(spare({ cutoff: NOW + 1.5 * HOUR }), NOW, true));
  const limit = (
    window: string,
    resetsIn: number,
    spendable: number,
  ): ProfileLimit & { spendable: number } => ({
    profile: "~/.claude-b",
    window,
    status: "allowed",
    utilization: 0.5,
    resetsAt: (NOW + resetsIn) / 1000,
    updatedAt: "",
    spendable,
  });
  // The 5-hour window resets sooner, but the week is what the offer is on.
  const chosen = offerSpare(
    [limit("five_hour", 3 * HOUR, 0.3), limit("seven_day", 5 * HOUR, 0.3)],
    NOW,
    () => false,
  );
  assertEquals(chosen?.window, "seven_day");
  // A week too near its reset: the 5-hour window, if it has the time.
  assertEquals(
    offerSpare(
      [limit("five_hour", 4 * HOUR, 0.3), limit("seven_day", HOUR, 0.3)],
      NOW,
      () => false,
    )?.window,
    "five_hour",
  );
});

Deno.test("a team's pace reads ahead or behind only past the band, and is told at most every half hour", () => {
  const target: QuotaTarget = {
    profile: "~/.claude-b",
    window: "seven_day",
    goal: 0.9,
    by: NOW + 4 * HOUR,
    startUsed: 0.5,
    startedAt: NOW,
  };
  // Halfway: 70% expected.
  const half = NOW + 2 * HOUR;
  assertEquals(paceOf(target, 0.72, half), "on");
  assertEquals(paceOf(target, 0.80, half), "ahead");
  assertEquals(paceOf(target, 0.60, half), "behind");
  assertEquals(paceToTell(target, "on", half), false);
  assertEquals(paceToTell(target, "ahead", half), true);
  const told = { ...target, told: "ahead" as const, toldAt: half };
  assertEquals(paceToTell(told, "on", half + 10 * 60_000), false);
  assertEquals(paceToTell(told, "on", half + 31 * 60_000), true);
});

async function offerHost(options: { reserve?: boolean } = {}) {
  const app = tempRepo("app");
  const clock = { now: NOW };
  const store = new Store(":memory:", () => new Date(clock.now));
  // claude-b is at 52% of its week, which resets in 3.5 hours: about 38%
  // will go unused. claude-a is the less used, where helm would put work.
  for (const [profile, used] of [["~/.claude-a", 0.3], ["~/.claude-b", 0.52]]) {
    const resetsAt = (NOW + 3.5 * HOUR) / 1000;
    store.database.prepare(
      `INSERT INTO limit_samples (profile, window, utilization, resets_at, at)
       VALUES (?, 'seven_day', ?, ?, ?)`,
    ).run(profile, used, resetsAt, NOW - 30 * HOUR);
    store.writeLimit({
      profile: profile as string,
      window: "seven_day",
      status: "allowed",
      utilization: used as number,
      resetsAt,
    });
  }
  const driver = new FakeDriver();
  let next = 0;
  const host = new AgentHost({
    store,
    drivers: [driver],
    config: {
      profiles: ["~/.claude-a", "~/.claude-b"],
      defaultProfile: "~/.claude-a",
      ...(options.reserve ? { reserveProfiles: ["~/.claude-b"] } : {}),
      defaultMode: "auto",
      defaultSandbox: false,
      idleReleaseMinutes: 0,
      nameSessions: false,
      worktreesRoot: app.worktreesRoot,
    },
    newId: () => `id-${++next}`,
    now: () => clock.now,
  });
  await host.start();
  let commands = 0;
  const execute = (command: object, issuedBy = "local") =>
    host.execute({ id: `c${++commands}`, issuedBy, ...command } as Command);
  const trusted = await execute({
    kind: "start",
    cwd: app.dir,
    prompt: "hello",
    trustDirectory: true,
    worktree: "earlier",
  });
  assertEquals(trusted.status, "succeeded", JSON.stringify(trusted));
  for (
    const [title, size] of [["Fold less", "S"], ["Layering test", "S"], [
      "Schema parsing",
      "M",
    ]]
  ) {
    const saved = await execute({
      kind: "save-dream",
      fields: { title, repo: app.dir, risk: "safe", size },
    });
    assertEquals(saved.status, "succeeded", JSON.stringify(saved));
  }
  // claude-a has spare too; the tests are about claude-b's.
  const offers = () =>
    host.describe().spareOffers.filter((offer) =>
      offer.profile === "~/.claude-b"
    );
  const session = (id: string) =>
    host.listSessions().find((each) => each.id === id)!;
  return { app, clock, store, driver, host, execute, offers, session };
}

Deno.test("an offer appears for an everyday account with spare, and Not now and Don't offer hold it", async () => {
  const h = await offerHost();
  try {
    const [offer] = h.offers();
    assertEquals(offer.profile, "~/.claude-b");
    assertEquals(offer.window, "seven_day");
    assert(offer.spendable > 0.3, String(offer.spendable));
    assertEquals(offer.picks.map((item) => item.title), [
      "Fold less",
      "Layering test",
      "Schema parsing",
    ]);

    const agent = await h.execute(
      { kind: "spare-offer", action: "snooze", profile: "~/.claude-b" },
      "session:someone",
    );
    assertEquals(agent.status, "failed");
    const snoozed = await h.execute({
      kind: "spare-offer",
      action: "snooze",
      profile: "~/.claude-b",
      window: "seven_day",
    });
    assertEquals(snoozed.status, "succeeded", JSON.stringify(snoozed));
    assertEquals(h.offers(), []);

    // Don't offer, then offer again: it comes back once the snooze is over.
    await h.execute({
      kind: "spare-offer",
      action: "never",
      profile: "~/.claude-b",
    });
    assertEquals(h.host.describe().spareOfferNever, ["~/.claude-b"]);
    await h.execute({
      kind: "spare-offer",
      action: "allow",
      profile: "~/.claude-b",
    });
    assertEquals(h.host.describe().spareOfferNever, []);
    assertEquals(h.offers(), []);

    // With the switch on, the run starts by itself: no offer at all.
    await h.execute({ kind: "set-spare-auto", on: true });
    assertEquals(h.host.describe().spareOffers, []);
    assertEquals(h.offers(), []);
  } finally {
    await h.host.stop();
    h.app.remove();
  }
});

Deno.test("no offer for a reserve account", async () => {
  const h = await offerHost({ reserve: true });
  try {
    assertEquals(
      h.offers().filter((offer) => offer.profile === "~/.claude-b"),
      [],
    );
  } finally {
    await h.host.stop();
    h.app.remove();
  }
});

Deno.test("Start these starts exactly the ticked dreams, pinned to the account, bonus or keep-going", async () => {
  const h = await offerHost();
  try {
    const [offer] = h.offers();
    const [first, second, third] = offer.picks;
    const agent = await h.execute(
      {
        kind: "spare-offer",
        action: "start",
        profile: offer.profile,
        window: offer.window,
        items: [{ id: first.id }],
      },
      "session:someone",
    );
    assertEquals(agent.status, "failed");

    const started = await h.execute({
      kind: "spare-offer",
      action: "start",
      profile: offer.profile,
      window: offer.window,
      items: [{ id: first.id }, { id: third.id, keepGoing: true }],
    });
    assertEquals(started.status, "succeeded", JSON.stringify(started));
    await settle();
    const teamId = started.result!.teamId as string;
    const members = h.host.listSessions().filter((each) =>
      each.teamId === teamId
    );
    assertEquals(members.map((each) => each.title).sort(), [
      "Fold less",
      "Schema parsing",
    ]);
    for (const member of members) {
      // On the spare account, not the least-used one.
      assertEquals(member.profile, "~/.claude-b");
      assertEquals(member.pin?.until, offer.cutoff);
    }
    const bonus = members.find((each) => each.title === "Fold less")!;
    const keep = members.find((each) => each.title === "Schema parsing")!;
    assertEquals(bonus.deadline?.at, offer.cutoff);
    // Kept on the account's reset, the cutoff before it.
    assertEquals(bonus.deadline?.reset?.window, offer.window);
    assert((bonus.deadline?.reset?.leadMs ?? 0) > 0);
    assertEquals(keep.deadline ?? null, null);
    const brief = JSON.stringify(
      h.driver.calls.filter((call) => call.id === bonus.id),
    );
    assertStringIncludes(brief, "bonus work only");
    // The dreams are under way, recorded as their sessions'.
    const dreams = h.host.describe().dreams;
    assertEquals(
      dreams.filter((each) => each.status === "running").map((each) =>
        each.title
      ).sort(),
      ["Fold less", "Schema parsing"],
    );
    const run = h.host.describe().spareRuns[0];
    assertEquals(run.teamId, teamId);
    assertEquals(run.picked?.sort(), [first.id, third.id].sort());
    assertEquals(
      run.items?.map((item) => item.sessionId).sort(),
      [bonus.id, keep.id].sort(),
    );
    // A second tap is refused; the offer is gone while the run goes.
    const again = await h.execute({
      kind: "spare-offer",
      action: "start",
      profile: offer.profile,
      window: offer.window,
      items: [{ id: second.id }],
    });
    assertEquals(again.error?.code, "run-going");
    assertEquals(h.offers(), []);
    // A member works only on what was ticked.
    const other = await h.driver.tool(bonus.id, "update_dream", {
      id: second.id,
      status: "running",
    });
    assertEquals(other.isError, true);
    // Its child stays on the account.
    const spawned = await h.driver.tool(bonus.id, "spawn_session", {
      prompt: "help",
      worktree: "help-1",
    });
    assertEquals(spawned.isError, false, spawned.text);
    await settle();
    assertEquals(
      h.host.listSessions().find((each) => each.parentId === bonus.id)
        ?.profile,
      "~/.claude-b",
    );
    // Ordinary new work takes no notice of the team: it goes first to the
    // account whose spare is about to go unused, the one the team paces on,
    // over a less used one that resets days later.
    h.store.writeLimit({
      profile: "~/.claude-a",
      window: "seven_day",
      status: "allowed",
      utilization: 0.3,
      resetsAt: (NOW + 5 * 24 * HOUR) / 1000,
    });
    const ordinary = await h.execute({
      kind: "start",
      cwd: h.app.dir,
      prompt: "something else",
      worktree: "other",
    });
    assertEquals(h.session(ordinary.sessionId!).profile, "~/.claude-b");

    // At the cutoff the bonus member is held and its dream goes back; the
    // keep-going one is unpinned and carries on.
    h.clock.now = offer.cutoff + 1000;
    h.host.checkTeams();
    await settle();
    assert(h.session(bonus.id).deadline?.firedAt !== undefined);
    assertEquals(h.session(bonus.id).burn?.throttled, true);
    assertEquals(h.session(keep.id).pin ?? null, null);
    assertEquals(
      h.host.describe().dreams.find((each) => each.id === first.id)?.status,
      "open",
    );
    // After the run, the keep-going member still lands only what the user
    // accepted: an agent's proposal, never accepted, stays at its PR.
    h.clock.now = offer.resetsAt + 1000;
    h.host.checkSpareRuns();
    assert(h.host.describe().spareRuns[0].endedAt !== null);
    const check = (h.driver.calls.findLast((call) =>
      call.method === "startSession" && call.id === keep.id
    ) as unknown as {
      input: { commandCheck: (t: string, i: unknown) => unknown };
    }).input.commandCheck;
    // Accepted (the user added it): it may land.
    assertEquals(
      (check("Bash", { command: "gh pr merge --squash" }) as {
        deny?: string;
      } | null)?.deny,
      undefined,
    );
  } finally {
    await h.host.stop();
    h.app.remove();
  }
});

Deno.test("a team ahead of its quota target starts nothing from its queue, and is told so", async () => {
  const h = await offerHost();
  try {
    for (const title of ["Tidy one", "Tidy two"]) {
      await h.execute({
        kind: "save-dream",
        fields: { title, repo: h.app.dir, risk: "safe", size: "S" },
      });
    }
    const [offer] = h.offers();
    // Five ticked, but a 38% budget allows three at once: two queue.
    const started = await h.execute({
      kind: "spare-offer",
      action: "start",
      profile: offer.profile,
      window: offer.window,
      items: offer.picks.map((item) => ({ id: item.id })),
    });
    assertEquals(started.status, "succeeded", JSON.stringify(started));
    await settle();
    const teamId = started.result!.teamId as string;
    const team = () => h.host.describe().teams.find((t) => t.id === teamId)!;
    const members = () =>
      h.host.listSessions().filter((each) => each.teamId === teamId);
    const working = members().length;
    assert(team().queue.length > 0, "some wait in the queue");
    // The account jumps well past the line: ahead.
    h.store.writeLimit({
      profile: "~/.claude-b",
      window: "seven_day",
      status: "allowed",
      utilization: 0.8,
      resetsAt: (NOW + 3.5 * HOUR) / 1000,
    });
    h.clock.now = NOW + 10 * 60_000;
    for (const member of members()) {
      h.driver.emit(member.id, claudeEvents.result());
    }
    await settle();
    h.host.checkTeams();
    await settle();
    assertEquals(members().length, working, "nothing more started");
    assertEquals(team().target?.told, "ahead");
  } finally {
    await h.host.stop();
    h.app.remove();
  }
});

Deno.test("ordinary work gets a spare account first; the spare-quota run there yields", async () => {
  const h = await offerHost();
  try {
    for (const title of ["Tidy one", "Tidy two"]) {
      await h.execute({
        kind: "save-dream",
        fields: { title, repo: h.app.dir, risk: "safe", size: "S" },
      });
    }
    // a, less used, resets days later: b's spare is the one about to go.
    h.store.writeLimit({
      profile: "~/.claude-a",
      window: "seven_day",
      status: "allowed",
      utilization: 0.3,
      resetsAt: (NOW + 5 * 24 * HOUR) / 1000,
    });
    const [offer] = h.offers();
    const started = await h.execute({
      kind: "spare-offer",
      action: "start",
      profile: offer.profile,
      window: offer.window,
      items: offer.picks.map((item) => ({ id: item.id })),
    });
    assertEquals(started.status, "succeeded", JSON.stringify(started));
    await settle();
    const teamId = started.result!.teamId as string;
    const team = () => h.host.describe().teams.find((t) => t.id === teamId)!;
    const members = () =>
      h.host.listSessions().filter((each) => each.teamId === teamId);
    const running = members().length;
    assert(running > 0 && team().queue.length > 0, "some wait in the queue");

    // Ordinary starts all go to b, the run's own members notwithstanding:
    // as many as b's spare can carry (one per 10%).
    const profiles: string[] = [];
    const ordinaryIds: string[] = [];
    for (let i = 0; i < 4; i++) {
      const ordinary = await h.execute({
        kind: "start",
        cwd: h.app.dir,
        prompt: `ordinary ${i}`,
        worktree: `ordinary-${i}`,
      });
      assertEquals(ordinary.status, "succeeded", JSON.stringify(ordinary));
      profiles.push(h.session(ordinary.sessionId!).profile);
      ordinaryIds.push(ordinary.sessionId!);
    }
    await settle();
    assertEquals(profiles, Array(4).fill("~/.claude-b"));

    // The members finish; ordinary work now uses b's spare, so the run
    // starts nothing more from its queue, and its members start no child.
    const queued = team().queue.length;
    h.clock.now = NOW + 5 * 60_000;
    for (const member of members()) {
      h.driver.emit(member.id, claudeEvents.result());
    }
    await settle();
    h.host.checkTeams();
    await settle();
    assertEquals(members().length, running, "nothing more started");
    assertEquals(team().queue.length, queued);
    const spawned = await h.driver.tool(members()[0].id, "spawn_session", {
      prompt: "help",
      worktree: "help-1",
    });
    assertEquals(spawned.isError, true, spawned.text);
    assertStringIncludes(spawned.text, "gives way");

    // The spare spent, ordinary starts are not steered off b because the
    // team still paces on it: b, the least used, takes the next one.
    for (const id of ordinaryIds) h.driver.emit(id, claudeEvents.result());
    await settle();
    // Both near the top of a fresh week, nothing spare on either; b has
    // the more room.
    for (
      const [profile, used] of [["~/.claude-a", 0.9], ["~/.claude-b", 0.85]]
    ) {
      h.store.writeLimit({
        profile: profile as string,
        window: "seven_day",
        status: "allowed",
        utilization: used as number,
        resetsAt: (NOW + 6 * 24 * HOUR) / 1000,
      });
    }
    const after = await h.execute({
      kind: "start",
      cwd: h.app.dir,
      prompt: "after",
      worktree: "after",
    });
    assertEquals(h.session(after.sessionId!).profile, "~/.claude-b");
  } finally {
    await h.host.stop();
    h.app.remove();
  }
});
