// Pins, deadlines and teams (docs/session-groups.md): a pinned family's
// children stay on its account until the pin's time; a deadline wraps a
// family up and holds it, once; a team starts what room allows and never
// what the user stopped.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import type { Command } from "../src/host/types.ts";
import {
  deadlineStep,
  nextReset,
  pump,
  QUEUE_LEAST_MS,
  resetDeadline,
  type Team,
  type TeamStart,
  trackReset,
  WRAP_MS,
} from "../src/host/teams.ts";
import { claudeEvents, FakeDriver } from "./fake-driver.ts";
import { tempRepo } from "./git-repo.ts";
import { settle, until } from "./bus-rig.ts";

const HOUR = 3_600_000;
const NOW = Date.parse("2026-12-18T09:00:00Z");

function start(over: Partial<TeamStart> = {}): TeamStart {
  return {
    cwd: "/x",
    prompt: "do it",
    title: "Item",
    provider: "claude",
    profile: "~/.claude-b",
    pinUntil: NOW + 4 * HOUR,
    deadline: NOW + 4 * HOUR,
    ...over,
  };
}

function team(over: Partial<Team> = {}): Team {
  return {
    id: "t",
    title: "T",
    createdAt: NOW,
    createdBy: "local",
    concurrent: 2,
    queue: [],
    missed: [],
    ...over,
  };
}

Deno.test("a deadline wraps up once, then holds once", () => {
  const at = NOW + HOUR;
  assertEquals(deadlineStep({ at }, NOW), null);
  assertEquals(deadlineStep({ at }, at - WRAP_MS), "wrap");
  assertEquals(deadlineStep({ at, wrappedAt: at - WRAP_MS }, at - 1), null);
  assertEquals(deadlineStep({ at, wrappedAt: at - WRAP_MS }, at), "hold");
  // helm was down through the wrap-up: it holds, with no late wrap-up.
  assertEquals(deadlineStep({ at }, at + HOUR), "hold");
  assertEquals(deadlineStep({ at, firedAt: at }, at + HOUR), null);
});

function limit(profile: string, window: string, resetsAt: number | null) {
  return {
    profile,
    window,
    status: "allowed",
    utilization: 0.3,
    resetsAt: resetsAt === null ? null : resetsAt / 1000,
    updatedAt: "",
  };
}

Deno.test("a reset deadline is the account's next reset of a window, the soonest by default", () => {
  const limits = [
    limit("~/a", "five_hour", NOW + 2 * HOUR),
    limit("~/a", "seven_day", NOW + 50 * HOUR),
    // A window whose reset has passed starts afresh at its next use.
    limit("~/b", "five_hour", NOW - HOUR),
  ];
  assertEquals(resetDeadline(limits, "~/a", null, NOW), {
    at: NOW + 2 * HOUR,
    reset: { window: "five_hour", leadMs: 0 },
  });
  assertEquals(
    resetDeadline(limits, "~/a", "seven_day", NOW, {
      leadMs: 30 * 60_000,
      setBy: "user",
    }),
    {
      at: NOW + 50 * HOUR - 30 * 60_000,
      reset: { window: "seven_day", leadMs: 30 * 60_000 },
      setBy: "user",
    },
  );
  assertEquals(nextReset(limits, "~/b", "five_hour", NOW), NOW + 5 * HOUR);
  // Nothing said of the window: no deadline.
  assertEquals(resetDeadline(limits, "~/b", "seven_day", NOW), null);
  // Too near to hold before.
  assertEquals(
    resetDeadline(limits, "~/a", "five_hour", NOW, { leadMs: 3 * HOUR }),
    null,
  );
});

Deno.test("a reset deadline follows its account's reset until it comes", () => {
  const deadline = {
    at: NOW + 2 * HOUR,
    reset: { window: "five_hour" as const, leadMs: 0 },
    wrappedAt: NOW + 2 * HOUR - WRAP_MS,
  };
  // The family moved to an account that resets later: held then, and told
  // to wrap up again.
  const later = trackReset(
    deadline,
    [limit("~/b", "five_hour", NOW + 4 * HOUR)],
    "~/b",
    NOW + HOUR,
  );
  assertEquals(later, {
    at: NOW + 4 * HOUR,
    reset: { window: "five_hour", leadMs: 0 },
  });
  // The same reset, give or take a reading: it stands.
  assertEquals(
    trackReset(
      deadline,
      [limit("~/a", "five_hour", NOW + 2 * HOUR + 20_000)],
      "~/a",
      NOW,
    ),
    null,
  );
  // Once it came, the next window's reset is never taken for it.
  assertEquals(
    trackReset(
      deadline,
      [limit("~/a", "five_hour", NOW + 7 * HOUR)],
      "~/a",
      NOW + 2 * HOUR,
    ),
    null,
  );
  // A fixed deadline is never moved.
  assertEquals(
    trackReset(
      { at: NOW + HOUR },
      [limit("~/a", "five_hour", NOW + 3 * HOUR)],
      "~/a",
      NOW,
    ),
    null,
  );
});

Deno.test("a team's queue starts as room allows, never while held", () => {
  const queue = [
    start({ title: "a" }),
    start({ title: "b" }),
    start({
      title: "late",
      deadline: NOW + QUEUE_LEAST_MS - 1,
    }),
  ];
  const free = pump(team({ queue }), 1, NOW);
  assertEquals(free.start.map((each) => each.title), ["a"]);
  assertEquals(free.drop.map((each) => each.title), ["late"]);
  assertEquals(pump(team({ queue, held: true }), 0, NOW).start, []);
  assertEquals(pump(team({ queue }), 0, NOW, true).start, []);
  // A start with no deadline is never too late.
  assertEquals(
    pump(team({ queue: [start({ deadline: null })] }), 0, NOW + 9 * HOUR)
      .start.length,
    1,
  );
});

async function teamHost() {
  const app = tempRepo("app");
  const clock = { now: NOW };
  const store = new Store(":memory:", () => new Date(clock.now));
  // ~/.claude-a is the less used: helm would put new work there.
  for (const [profile, used] of [["~/.claude-a", 0.1], ["~/.claude-b", 0.6]]) {
    store.writeLimit({
      profile: profile as string,
      window: "seven_day",
      status: "allowed",
      utilization: used as number,
      resetsAt: (NOW + 100 * HOUR) / 1000,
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
  const session = (id: string) =>
    host.listSessions().find((each) => each.id === id)!;
  return { app, clock, store, driver, host, execute, session };
}

Deno.test("a pinned family's children stay on its account until the pin's time", async () => {
  const h = await teamHost();
  try {
    const started = await h.execute({
      kind: "start",
      cwd: h.app.dir,
      prompt: "work",
      profile: "~/.claude-b",
      worktree: "pinned",
      pin: { until: NOW + HOUR },
    });
    assertEquals(started.status, "succeeded", JSON.stringify(started));
    const rootId = started.sessionId!;
    assertEquals(h.session(rootId).pin?.profile, "~/.claude-b");
    const spawned = await h.driver.tool(rootId, "spawn_session", {
      prompt: "help",
      worktree: "child-1",
    });
    assertEquals(spawned.isError, false, spawned.text);
    await settle();
    const children = () =>
      h.host.listSessions().filter((each) => each.parentId === rootId);
    assertEquals(children()[0].profile, "~/.claude-b");
    // Only the root keeps the pin; a child reads it through the root.
    assertEquals(children()[0].pin ?? null, null);

    // The pin ends at its time: later children are placed as usual.
    h.clock.now = NOW + HOUR + 1;
    h.host.checkTeams();
    assertEquals(h.session(rootId).pin ?? null, null);
    const again = await h.driver.tool(rootId, "spawn_session", {
      prompt: "help more",
      worktree: "child-2",
    });
    assertEquals(again.isError, false, again.text);
    await settle();
    assertEquals(
      children().map((each) => each.profile).sort(),
      ["~/.claude-a", "~/.claude-b"],
    );
  } finally {
    await h.host.stop();
    h.app.remove();
  }
});

Deno.test("a pinned family does not fall over when its account is paused", async () => {
  const h = await teamHost();
  try {
    const started = await h.execute({
      kind: "start",
      cwd: h.app.dir,
      prompt: "work",
      profile: "~/.claude-b",
      worktree: "pinned",
      pin: { until: null },
    });
    const rootId = started.sessionId!;
    await h.execute({
      kind: "set-profile-paused",
      profile: "~/.claude-b",
      paused: true,
    });
    const spawned = await h.driver.tool(rootId, "spawn_session", {
      prompt: "help",
      worktree: "child-1",
    });
    assertEquals(spawned.isError, true);
    assertStringIncludes(spawned.text, "paused");
    // Only the user pins, and only a root.
    const agent = await h.execute(
      { kind: "set-pin", sessionId: rootId, pinned: false },
      "session:someone",
    );
    assertEquals(agent.status, "failed");
    const unpinned = await h.execute({
      kind: "set-pin",
      sessionId: rootId,
      pinned: false,
    });
    assertEquals(unpinned.status, "succeeded");
    assertEquals(h.session(rootId).pin ?? null, null);
  } finally {
    await h.host.stop();
    h.app.remove();
  }
});

Deno.test("a deadline tells the family to wrap up, then holds it, once", async () => {
  const h = await teamHost();
  try {
    const started = await h.execute({
      kind: "start",
      cwd: h.app.dir,
      prompt: "work",
      worktree: "bonus",
      deadline: NOW + HOUR,
    });
    const rootId = started.sessionId!;
    await settle();
    assertEquals(h.session(rootId).status, "working");
    h.clock.now = NOW + HOUR - WRAP_MS + 1;
    h.host.checkTeams();
    await settle();
    assert(
      h.driver.calls.some((call) =>
        call.id === rootId && JSON.stringify(call).includes("Wrap up now")
      ),
      "told to wrap up",
    );
    assert(h.session(rootId).deadline?.wrappedAt !== undefined);
    h.clock.now = NOW + HOUR + 1;
    h.host.checkTeams();
    await settle();
    assert(h.session(rootId).deadline?.firedAt !== undefined);
    assertEquals(h.session(rootId).burn?.throttled, true);
    // It fires once: the user typing to it lifts the hold, and it stays
    // lifted.
    const fired = h.session(rootId).deadline!.firedAt;
    h.clock.now += 5 * 60_000;
    h.host.checkTeams();
    assertEquals(h.session(rootId).deadline?.firedAt, fired);
  } finally {
    await h.host.stop();
    h.app.remove();
  }
});

Deno.test("a team starts what room allows, queues the rest, and Stop all holds the queue", async () => {
  const h = await teamHost();
  try {
    const item = (title: string): TeamStart => ({
      cwd: h.app.dir,
      prompt: `do ${title}`,
      title,
      worktree: `team-${title}`,
      provider: "claude",
      profile: "~/.claude-b",
      pinUntil: NOW + 4 * HOUR,
      deadline: NOW + 4 * HOUR,
    });
    const agent = await h.execute(
      {
        kind: "start-team",
        title: "Spare",
        concurrent: 1,
        starts: [item("one")],
      },
      "session:someone",
    );
    assertEquals(agent.status, "failed");

    const made = await h.execute({
      kind: "start-team",
      title: "Spare",
      concurrent: 1,
      starts: [item("one"), item("two"), item("three")],
    });
    assertEquals(made.status, "succeeded", JSON.stringify(made));
    const teamId = made.result!.teamId as string;
    const members = () =>
      h.host.listSessions().filter((each) => each.teamId === teamId);
    assertEquals(members().map((each) => each.title), ["one"]);
    assertEquals(members()[0].profile, "~/.claude-b");
    assertEquals(members()[0].pin?.until, NOW + 4 * HOUR);
    assertEquals(h.host.describe().teams[0].queue.length, 2);

    // While one works, nothing more starts.
    await settle();
    h.host.checkTeams();
    assertEquals(members().length, 1);
    // Once it is done, the next starts.
    h.driver.emit(members()[0].id, claudeEvents.result());
    await settle();
    h.host.checkTeams();
    await until(() => members().length === 2);
    assertEquals(members().map((each) => each.title).sort(), ["one", "two"]);

    // Stop all: the working one stops, and nothing more starts, even with
    // room.
    const stopped = await h.execute({ kind: "team", teamId, action: "stop" });
    assertEquals(stopped.status, "succeeded", JSON.stringify(stopped));
    await settle();
    assertEquals(h.host.describe().teams[0].held, true);
    const two = members().find((each) => each.title === "two")!;
    assert(
      h.driver.calls.some((call) =>
        call.method === "cancel" && call.id === two.id
      ),
      "the working member was stopped",
    );
    // The provider ends the stopped turn.
    h.driver.emit(two.id, claudeEvents.result());
    await settle();
    h.host.checkTeams();
    await settle();
    assertEquals(members().length, 2);
    // The user lets it go on.
    await h.execute({ kind: "team", teamId, action: "resume" });
    await until(() => members().length === 3);
    assertEquals(members().length, 3);
  } finally {
    await h.host.stop();
    h.app.remove();
  }
});

Deno.test("pause at reset: wrapped up before the account's reset, held at it, done with once the user speaks", async () => {
  const h = await teamHost();
  try {
    // ~/.claude-a's week resets at NOW + 100 h; its 5-hour window at +3 h.
    h.store.writeLimit({
      profile: "~/.claude-a",
      window: "five_hour",
      status: "allowed",
      utilization: 0.2,
      resetsAt: (NOW + 3 * HOUR) / 1000,
    });
    const started = await h.execute({
      kind: "start",
      cwd: h.app.dir,
      prompt: "work",
      profile: "~/.claude-a",
      worktree: "until-reset",
      untilReset: true,
    });
    assertEquals(started.status, "succeeded", JSON.stringify(started));
    const rootId = started.sessionId!;
    assertEquals(h.session(rootId).deadline?.at, NOW + 3 * HOUR);
    assertEquals(h.session(rootId).deadline?.reset?.window, "five_hour");
    await settle();

    // The window was reckoned afresh: the deadline follows it.
    h.store.writeLimit({
      profile: "~/.claude-a",
      window: "five_hour",
      status: "allowed",
      utilization: 0.2,
      resetsAt: (NOW + 4 * HOUR) / 1000,
    });
    h.clock.now = NOW + HOUR;
    h.host.checkTeams();
    assertEquals(h.session(rootId).deadline?.at, NOW + 4 * HOUR);

    h.clock.now = NOW + 4 * HOUR - WRAP_MS + 1;
    h.host.checkTeams();
    await settle();
    assert(
      h.driver.calls.some((call) =>
        call.id === rootId &&
        JSON.stringify(call).includes("when its account's quota resets")
      ),
      "told to wrap up before the reset",
    );
    h.clock.now = NOW + 4 * HOUR + 1;
    h.host.checkTeams();
    await settle();
    assert(h.session(rootId).deadline?.firedAt !== undefined);
    assertEquals(h.session(rootId).burn?.throttled, true);

    // The user picks it up again: the deadline is done with.
    h.driver.emit(rootId, claudeEvents.result());
    await settle();
    const typed = await h.execute({
      kind: "prompt",
      sessionId: rootId,
      text: "go on",
    });
    assertEquals(typed.status, "succeeded", JSON.stringify(typed));
    assertEquals(h.session(rootId).deadline ?? null, null);
  } finally {
    await h.host.stop();
    h.app.remove();
  }
});

Deno.test("only the user sets a reset deadline, on a root, and only on a window the account knows", async () => {
  const h = await teamHost();
  try {
    const started = await h.execute({
      kind: "start",
      cwd: h.app.dir,
      prompt: "work",
      profile: "~/.claude-a",
      worktree: "mark-later",
    });
    const rootId = started.sessionId!;
    const agent = await h.execute(
      { kind: "set-deadline", sessionId: rootId, at: null, reset: true },
      "session:someone",
    );
    assertEquals(agent.status, "failed");
    // No 5-hour figures for this account.
    const none = await h.execute({
      kind: "set-deadline",
      sessionId: rootId,
      at: null,
      reset: "five_hour",
    });
    assertEquals(none.status, "failed");
    const week = await h.execute({
      kind: "set-deadline",
      sessionId: rootId,
      at: null,
      reset: "seven_day",
    });
    assertEquals(week.status, "succeeded", JSON.stringify(week));
    assertEquals(h.session(rootId).deadline?.at, NOW + 100 * HOUR);
    assertEquals(h.session(rootId).deadline?.setBy, "user");
    const cleared = await h.execute({
      kind: "set-deadline",
      sessionId: rootId,
      at: null,
    });
    assertEquals(cleared.status, "succeeded");
    assertEquals(h.session(rootId).deadline ?? null, null);
  } finally {
    await h.host.stop();
    h.app.remove();
  }
});

Deno.test("pause_at_reset: a session marks itself on the user's word; it only narrows", async () => {
  const h = await teamHost();
  try {
    const started = await h.execute({
      kind: "start",
      cwd: h.app.dir,
      prompt: "use what's left before the reset",
      profile: "~/.claude-a",
      worktree: "self-mark",
    });
    const rootId = started.sessionId!;
    await settle();
    const none = await h.driver.tool(rootId, "pause_at_reset", {
      window: "five_hour",
    });
    assert(none.isError, "no 5-hour figures for the account");
    const bad = await h.driver.tool(rootId, "pause_at_reset", {
      window: "fortnight",
    });
    assert(bad.isError);
    const set = await h.driver.tool(rootId, "pause_at_reset", {});
    assertEquals(set.isError, false, set.text);
    assertStringIncludes(set.text, "weekly quota resets");
    assertEquals(h.session(rootId).deadline?.at, NOW + 100 * HOUR);
    assertEquals(h.session(rootId).deadline?.setBy, "agent");
    // A sooner deadline the user set stands.
    await h.execute({
      kind: "set-deadline",
      sessionId: rootId,
      at: NOW + HOUR,
    });
    const again = await h.driver.tool(rootId, "pause_at_reset", {});
    assertStringIncludes(again.text, "nothing changed");
    assertEquals(h.session(rootId).deadline?.at, NOW + HOUR);
  } finally {
    await h.host.stop();
    h.app.remove();
  }
});

Deno.test("spawn_session untilReset: the sub-agent is held at its account's reset, apart from its family, until the user writes to it", async () => {
  const h = await teamHost();
  try {
    for (const profile of ["~/.claude-a", "~/.claude-b"]) {
      h.store.writeLimit({
        profile,
        window: "five_hour",
        status: "allowed",
        utilization: 0.2,
        resetsAt: (NOW + 2 * HOUR) / 1000,
      });
    }
    const started = await h.execute({
      kind: "start",
      cwd: h.app.dir,
      prompt: "work",
      worktree: "parent",
    });
    const rootId = started.sessionId!;
    await settle();
    const refused = await h.driver.tool(rootId, "spawn_session", {
      prompt: "help",
      untilReset: "fortnight",
    });
    assert(refused.isError);
    const spawned = await h.driver.tool(rootId, "spawn_session", {
      prompt: "help",
      worktree: "child-reset",
      untilReset: "soonest",
    });
    assertEquals(spawned.isError, false, spawned.text);
    await settle();
    const child = () =>
      h.host.listSessions().find((each) => each.parentId === rootId)!;
    assertEquals(child().deadline?.at, NOW + 2 * HOUR);
    assertEquals(child().deadline?.setBy, "agent");
    assertEquals(h.session(rootId).deadline ?? null, null);

    h.clock.now = NOW + 2 * HOUR + 1;
    h.host.checkTeams();
    await settle();
    assert(child().deadline?.firedAt !== undefined);
    assert(
      h.driver.calls.some((call) =>
        call.method === "cancel" && call.id === child().id
      ),
      "the sub-agent's turn was stopped",
    );
    // Its parent is not held, and cannot wake it.
    assertEquals(h.session(rootId).burn?.throttled ?? false, false);
    h.driver.emit(child().id, claudeEvents.result());
    await settle();
    const woken = await h.driver.tool(rootId, "send_message", {
      to: child().id,
      text: "go on",
    });
    assert(woken.isError, woken.text);
    assertStringIncludes(woken.text, "only the user starts it again");
    // The user can.
    const typed = await h.execute({
      kind: "prompt",
      sessionId: child().id,
      text: "carry on",
    });
    assertEquals(typed.status, "succeeded", JSON.stringify(typed));
    assertEquals(child().deadline ?? null, null);
  } finally {
    await h.host.stop();
    h.app.remove();
  }
});
