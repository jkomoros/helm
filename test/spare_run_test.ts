// A spare-quota run (docs/spare-quota.md, §5): started only by the user on
// an account with spare quota, pinned there with its family, refused a
// merge, told to wrap up at the cutoff and stopped at the reset.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import type { Command } from "../src/host/types.ts";
import {
  autoPick,
  childrenFor,
  MAX_RUNS_PER_DAY,
  pastRunsText,
  type SpareRun,
  spareStep,
  withItem,
} from "../src/host/spare-run.ts";
import { FakeDriver } from "./fake-driver.ts";
import { tempRepo } from "./git-repo.ts";
import { settle, until } from "./bus-rig.ts";

const HOUR = 3_600_000;
const NOW = Date.parse("2026-12-16T15:00:00Z");

function run(over: Partial<SpareRun> = {}): SpareRun {
  return {
    id: "r",
    rootId: "root",
    profile: "~/.claude-b",
    provider: "claude",
    window: "five_hour",
    budget: 0.8,
    startUtilization: 0.1,
    cutoff: NOW + HOUR,
    resetsAt: NOW + HOUR + 15 * 60_000,
    startedAt: NOW,
    startedBy: "alice",
    wrappedAt: null,
    endedAt: null,
    endReason: null,
    endUtilization: null,
    ...over,
  };
}

Deno.test("a run wraps up at its cutoff and ends at its reset or when spent", () => {
  assertEquals(spareStep(run(), NOW, 0.5, true), null);
  assertEquals(spareStep(run(), NOW + HOUR, 0.5, true), { kind: "wrap" });
  assertEquals(
    spareStep(run({ wrappedAt: NOW + HOUR }), NOW + HOUR + 60_000, 0.5, true),
    null,
  );
  assertEquals(spareStep(run(), NOW + 2 * HOUR, 0.5, true), {
    kind: "end",
    reason: "reset",
  });
  assertEquals(spareStep(run(), NOW, 0, true), {
    kind: "end",
    reason: "spent",
  });
  assertEquals(spareStep(run(), NOW, 0.5, false), {
    kind: "end",
    reason: "finished",
  });
  assertEquals([childrenFor(0.05), childrenFor(0.3), childrenFor(0.9)], [
    1,
    2,
    6,
  ]);
});

async function spareHost(codex = false) {
  const app = tempRepo("app");
  const clock = { now: NOW };
  const store = new Store(":memory:", () => new Date(clock.now));
  // Two hours of a quiet account, then its figure now: most of its
  // 5-hour window is spare, and its week has plenty.
  const accounts = [["~/.claude-a", 0.5], ["~/.claude-b", 0.02]];
  if (codex) accounts.push(["~/.codex-b", 0.02]);
  for (const [profile, used] of accounts) {
    const resetsAt = (NOW + 2 * HOUR) / 1000;
    const week = (NOW + 100 * HOUR) / 1000;
    store.database.prepare(
      `INSERT INTO limit_samples (profile, window, utilization, resets_at, at)
       VALUES (?, 'five_hour', ?, ?, ?), (?, 'seven_day', ?, ?, ?)`,
    ).run(
      profile,
      used,
      resetsAt,
      NOW - 2 * HOUR,
      profile,
      0.01,
      week,
      NOW - 2 * HOUR,
    );
    store.writeLimit({
      profile: profile as string,
      window: "five_hour",
      status: "allowed",
      utilization: used as number,
      resetsAt,
    });
    store.writeLimit({
      profile: profile as string,
      window: "seven_day",
      status: "allowed",
      utilization: 0.01,
      resetsAt: week,
    });
  }
  const driver = new FakeDriver();
  const codexDriver = new FakeDriver("codex");
  let next = 0;
  const host = new AgentHost({
    store,
    drivers: codex ? [driver, codexDriver] : [driver],
    config: {
      // ~/.claude-a is the more used: a child would go to b anyway, so the
      // run is pinned to a, the account with the reset coming.
      profiles: ["~/.claude-a", "~/.claude-b"],
      defaultProfile: "~/.claude-a",
      ...(codex ? { codexProfiles: ["~/.codex-b"] } : {}),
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
  // The user has worked in the repository before: it is trusted.
  const trusted = await execute({
    kind: "start",
    cwd: app.dir,
    prompt: "hello",
    trustDirectory: true,
    worktree: "earlier",
  });
  assertEquals(trusted.status, "succeeded", JSON.stringify(trusted));
  const dream = await execute({
    kind: "save-dream",
    fields: { title: "Make it faster", repo: app.dir, risk: "safe" },
  });
  assertEquals(dream.status, "succeeded", JSON.stringify(dream));
  return { app, clock, store, driver, codexDriver, host, execute };
}

Deno.test("Spend it: only the user, only with spare, and the run stays on its account", async () => {
  const h = await spareHost();
  try {
    const spares = h.host.limits().filter((limit) =>
      limit.window === "five_hour"
    ).map((limit) => [limit.profile, limit.spendable]);
    assert((spares.find(([p]) => p === "~/.claude-b")![1] as number) > 0.5);

    const agent = await h.execute(
      { kind: "spend-spare", profile: "~/.claude-b" },
      "session:someone",
    );
    assertEquals(agent.status, "failed");

    const started = await h.execute({
      kind: "spend-spare",
      profile: "~/.claude-b",
    });
    assertEquals(started.status, "succeeded", JSON.stringify(started));
    const rootId = started.sessionId!;
    const root = h.host.listSessions().find((s) => s.id === rootId)!;
    assertEquals(root.profile, "~/.claude-b");
    assertStringIncludes(root.title, "Spare quota: Claude until");
    // Held at the account's reset by its deadline, wrapped up at the cutoff.
    const run = h.host.describe().spareRuns[0];
    assertEquals(root.deadline?.at, run.resetsAt);
    assertEquals(root.deadline?.reset?.leadMs, 0);
    assertEquals(root.deadline?.wrapMs, run.resetsAt - run.cutoff);
    const brief = JSON.stringify(
      h.driver.calls.filter((call) => call.id === rootId),
    );
    assertStringIncludes(brief, "Make it faster");
    assertStringIncludes(brief, "accepted: may land");
    assertEquals(h.host.describe().spareRuns.length, 1);

    // A second on the same account is refused while the first goes.
    const again = await h.execute({
      kind: "spend-spare",
      profile: "~/.claude-b",
    });
    assertEquals(again.error?.code, "run-going");

    // Its child stays on the spare account, even where helm would pick
    // another; another provider is refused.
    const spawned = await h.driver.tool(rootId, "spawn_session", {
      prompt: "do item 1",
      worktree: "item-1",
    });
    assertEquals(spawned.isError, false, spawned.text);
    await settle();
    const child = h.host.listSessions().find((s) => s.parentId === rootId)!;
    assertEquals(child.profile, "~/.claude-b");

    // Merging is refused for a session with no item of its own; other
    // commands are not.
    const check = (h.driver.calls.findLast((call) =>
      call.method === "startSession" && call.id === child.id
    ) as unknown as {
      input: { commandCheck: (t: string, i: unknown) => unknown };
    }).input.commandCheck;
    assert(
      (check("Bash", { command: "gh pr merge 12 --squash" }) as {
        deny?: string;
      }).deny,
    );
    assertEquals(check("Bash", { command: "gh pr create --fill" }), null);

    // The run marks its item; an outsider may not.
    const dreamId = h.host.describe().dreams[0].id;
    const marked = await h.driver.tool(child.id, "update_dream", {
      id: dreamId,
      status: "ready",
      pr: "https://github.com/acme/app/pull/1",
    });
    assertEquals(marked.isError, false, marked.text);
    assertEquals(h.host.describe().dreams[0].status, "ready");
    // The run keeps what it did with each item, for sizing later runs.
    assertEquals(
      h.host.describe().spareRuns[0].items?.map((item) =>
        item.status
      ),
      ["ready"],
    );
    const merge = () =>
      (check("Bash", { command: "gh pr merge --squash" }) as {
        deny?: string;
      } | null)?.deny;
    // The user added that item, so it is accepted: its session may land it.
    assertEquals(merge(), undefined);

    // An agent's proposal the user never accepted may run, but not land.
    const earlier = h.host.listSessions().find((s) =>
      !s.parentId &&
      s.id !== rootId
    )!;
    const proposed = await h.driver.tool(earlier.id, "propose_dream", {
      title: "Tidy the parser",
      repo: h.app.dir,
      risk: "safe",
    });
    assertEquals(proposed.isError, false, proposed.text);
    const theirs = h.host.describe().dreams.find((d) =>
      d.title === "Tidy the parser"
    )!;
    const took = await h.driver.tool(rootId, "update_dream", {
      id: theirs.id,
      status: "running",
      session: child.id,
    });
    assertEquals(took.isError, false, took.text);
    assertStringIncludes(merge() ?? "", "not accepted by the user");
    // The refusal names the item, and how to ask the user for it in place.
    assertStringIncludes(merge() ?? "", `[${theirs.id}]`);
    assertStringIncludes(
      merge() ?? "",
      `"action": "dream-accepted", "id": "${theirs.id}"`,
    );
    // Left unfinished, it goes back to waiting for the user, not ranked.
    await h.driver.tool(child.id, "update_dream", {
      id: theirs.id,
      status: "open",
    });
    assertEquals(
      h.host.describe().dreams.find((d) => d.id === theirs.id)!.status,
      "proposed",
    );
    // Accepting it later makes it landable.
    const accepted = await h.execute({
      kind: "save-dream",
      dreamId: theirs.id,
      fields: {},
      status: "open",
    });
    assertEquals(accepted.status, "succeeded", JSON.stringify(accepted));
    assertEquals(merge(), undefined);
    // A session outside the run cannot be named as an item's worker.
    const outside = await h.driver.tool(rootId, "update_dream", {
      id: theirs.id,
      session: earlier.id,
    });
    assertEquals(outside.isError, true);
  } finally {
    await h.host.stop();
    h.app.remove();
  }
});

Deno.test("the user's own \"land it\" in a run's session accepts its item", async () => {
  const h = await spareHost();
  try {
    const started = await h.execute({
      kind: "spend-spare",
      profile: "~/.claude-b",
    });
    const rootId = started.sessionId!;
    await h.driver.tool(rootId, "spawn_session", {
      prompt: "do it",
      worktree: "item-2",
    });
    await settle();
    const child = h.host.listSessions().find((s) => s.parentId === rootId)!;
    const earlier = h.host.listSessions().find((s) =>
      !s.parentId && s.id !== rootId
    )!;
    await h.driver.tool(earlier.id, "propose_dream", {
      title: "Tidy the parser",
      repo: h.app.dir,
      risk: "safe",
    });
    const theirs = () =>
      h.host.describe().dreams.find((d) => d.title === "Tidy the parser")!;
    await h.driver.tool(rootId, "update_dream", {
      id: theirs().id,
      status: "ready",
      session: child.id,
    });
    const say = (text: string, issuedBy?: string) =>
      h.execute({ kind: "prompt", sessionId: child.id, text }, issuedBy);
    // Words that are no go, and an agent's words, accept nothing.
    await say("don't land it yet");
    await say("can you merge it after the checks?");
    await say("land it", `session:${rootId}`);
    await settle();
    assertEquals(theirs().accepted ?? false, false);
    // The user's own word is their Accept.
    const went = await say("OK, land it.");
    assertEquals(went.status, "succeeded", JSON.stringify(went));
    assertEquals(theirs().accepted, true);
    assertEquals(theirs().status, "ready");
  } finally {
    await h.host.stop();
    h.app.remove();
  }
});

Deno.test("a run on a provider whose commands helm cannot check takes only accepted, safe dreams", async () => {
  const h = await spareHost(true);
  try {
    // Only an agent's proposal, not accepted: nothing a Codex run may take.
    const mine = h.host.describe().dreams[0];
    await h.execute({
      kind: "save-dream",
      dreamId: mine.id,
      fields: {},
      status: "dropped",
    });
    const earlier = h.host.listSessions()[0];
    const proposed = await h.driver.tool(earlier.id, "propose_dream", {
      title: "Tidy the parser",
      repo: h.app.dir,
      risk: "safe",
    });
    assertEquals(proposed.isError, false, proposed.text);
    const refused = await h.execute({
      kind: "spend-spare",
      profile: "~/.codex-b",
    });
    assertEquals(refused.error?.code, "no-dreams", JSON.stringify(refused));
    // A Claude run, whose merges helm checks, may still work on it.
    const claude = await h.execute({
      kind: "spend-spare",
      profile: "~/.claude-b",
    });
    assertEquals(claude.status, "succeeded", JSON.stringify(claude));

    // Accepted and safe, and one the user marked "ask first": the Codex run
    // is briefed with the first alone.
    const theirs = h.host.describe().dreams.find((d) =>
      d.title === "Tidy the parser"
    )!;
    const accepted = await h.execute({
      kind: "save-dream",
      dreamId: theirs.id,
      fields: {},
      status: "open",
    });
    assertEquals(accepted.status, "succeeded", JSON.stringify(accepted));
    await h.execute({
      kind: "save-dream",
      fields: { title: "Rework the schema", repo: h.app.dir, risk: "ask" },
    });
    // The user has run Codex there before.
    const trusted = await h.execute({
      kind: "start",
      cwd: h.app.dir,
      provider: "codex",
      profile: "~/.codex-b",
      prompt: "hello",
      trustDirectory: true,
    });
    assertEquals(trusted.status, "succeeded", JSON.stringify(trusted));
    const started = await h.execute({
      kind: "spend-spare",
      profile: "~/.codex-b",
    });
    assertEquals(started.status, "succeeded", JSON.stringify(started));
    const brief = JSON.stringify(
      h.codexDriver.calls.filter((call) => call.id === started.sessionId),
    );
    assertStringIncludes(brief, "Tidy the parser");
    assertStringIncludes(brief, "helm cannot check this account's commands");
    assert(!brief.includes("Rework the schema"));
  } finally {
    await h.host.stop();
    h.app.remove();
  }
});

Deno.test("at the cutoff the family is told to wrap up; at the reset it stops", async () => {
  const h = await spareHost();
  try {
    const started = await h.execute({
      kind: "spend-spare",
      profile: "~/.claude-b",
    });
    assertEquals(started.status, "succeeded", JSON.stringify(started));
    const rootId = started.sessionId!;
    await settle();
    const run = h.host.describe().spareRuns[0];
    h.clock.now = run.cutoff + 1000;
    h.host.checkSpareRuns();
    await settle();
    assert(h.host.describe().spareRuns[0].wrappedAt !== null);
    const told = h.driver.calls.some((call) =>
      (call.method === "prompt" || call.method === "startSession") &&
      call.id === rootId &&
      JSON.stringify(call).includes("time is up")
    );
    assert(told, "the spender was told to wrap up");
    h.clock.now = run.resetsAt + 1000;
    h.host.checkSpareRuns();
    await settle();
    const ended = h.host.describe().spareRuns[0];
    assert(ended.endedAt !== null);
    assert(ended.endReason === "reset" || ended.endReason === "finished");
  } finally {
    await h.host.stop();
    h.app.remove();
  }
});

Deno.test("no run on a paused or unknown account, or during a demo", async () => {
  const h = await spareHost();
  try {
    await h.execute({
      kind: "set-profile-paused",
      profile: "~/.claude-a",
      paused: true,
    });
    const paused = await h.execute({
      kind: "spend-spare",
      profile: "~/.claude-a",
    });
    assertEquals(paused.error?.code, "not-everyday");
    const unknown = await h.execute({
      kind: "spend-spare",
      profile: "~/.nowhere",
    });
    assertEquals(unknown.error?.code, "unknown-profile");
    await h.execute({
      kind: "set-quiet",
      until: NOW + HOUR,
    });
    const quiet = await h.execute({
      kind: "spend-spare",
      profile: "~/.claude-b",
    });
    assertEquals(quiet.error?.code, "quiet");
  } finally {
    await h.host.stop();
    h.app.remove();
  }
});

Deno.test("a run starts by itself only when nothing holds it back", () => {
  const spare = {
    profile: "~/.claude-b",
    window: "five_hour" as const,
    spendable: 0.8,
    resetsAt: NOW + 2 * HOUR,
    cutoff: NOW + 2 * HOUR - 15 * 60_000,
  };
  assertEquals(autoPick([spare], [], NOW, false, 3), spare);
  // Quiet, or nothing to spend it on.
  assertEquals(autoPick([spare], [], NOW, true, 3), null);
  assertEquals(autoPick([spare], [], NOW, false, 0), null);
  // A run going there, or one ended within the hour.
  assertEquals(autoPick([spare], [run()], NOW, false, 3), null);
  assertEquals(
    autoPick([spare], [run({ endedAt: NOW - 30 * 60_000 })], NOW, false, 3),
    null,
  );
  assertEquals(
    autoPick([spare], [run({ endedAt: NOW - 2 * HOUR })], NOW, false, 3),
    spare,
  );
  // The day's cap, counting runs on any account.
  const day = Array.from(
    { length: MAX_RUNS_PER_DAY },
    (_, i) =>
      run({
        id: `r${i}`,
        profile: "~/.other",
        startedAt: NOW - HOUR,
        endedAt: NOW - HOUR,
      }),
  );
  assertEquals(autoPick([spare], day, NOW, false, 3), null);
});

Deno.test("with the switch on, helm starts a run by itself, as helm", async () => {
  const h = await spareHost();
  try {
    h.host.checkSpareRuns();
    await settle();
    assertEquals(h.host.describe().spareRuns.length, 0);
    const agent = await h.execute(
      { kind: "set-spare-auto", on: true },
      "session:someone",
    );
    assertEquals(agent.status, "failed");
    const on = await h.execute({ kind: "set-spare-auto", on: true });
    assertEquals(on.status, "succeeded", JSON.stringify(on));
    assertEquals(h.host.describe().spareAuto, true);
    // A run has begun once its session is there: its worktree takes git a
    // moment to make.
    const begun = () =>
      h.host.describe().spareRuns.filter((run) =>
        h.host.listSessions().some((session) => session.id === run.rootId)
      ).length;
    h.host.checkSpareRuns();
    await until(() => begun() === 1);
    const [started] = h.host.describe().spareRuns;
    // Both accounts have room in the fixture; either is a fair pick.
    assert(["~/.claude-a", "~/.claude-b"].includes(started.profile));
    assertEquals(started.startedBy, "auto");
    // One run per account: the next look takes the other spare account,
    // and the one after starts nothing more while both go.
    h.host.checkSpareRuns();
    await until(() => begun() === 2);
    assertEquals(
      new Set(h.host.describe().spareRuns.map((run) => run.profile)).size,
      2,
    );
    h.host.checkSpareRuns();
    await settle();
    assertEquals(h.host.describe().spareRuns.length, 2);
    // Both started: two runs in one minute do not clash on a branch name.
    assert(h.host.describe().spareRuns.every((run) => run.endedAt === null));
  } finally {
    await h.host.stop();
    h.app.remove();
  }
});

Deno.test("past runs are told to the next, for sizing its picks", () => {
  const item = { id: "d1", title: "Faster", size: "M", kind: "build" };
  const ended = withItem(
    withItem(run({ endedAt: NOW + HOUR, endUtilization: 0.4 }), {
      ...item,
      status: "running",
    }),
    { ...item, status: "ready" },
  );
  assertEquals(ended.items!.length, 1);
  const text = pastRunsText([ended, run()], () => "Claude");
  assertEquals(
    text,
    "- Claude: used 30% of a 5-hour window in 1.0h, of 80% spare. " +
      "Faster (build M: ready)",
  );
  // A run still going, or one that touched nothing, says nothing.
  assertEquals(pastRunsText([run()], () => "Claude"), "");
});

// Ordinary work fills `profile`'s spare: more sessions working there than
// its spare can keep busy (`spareRoom`, at most ten).
async function fillWithOrdinary(
  h: Awaited<ReturnType<typeof spareHost>>,
  profile: string,
) {
  for (let i = 0; i < 11; i++) {
    const started = await h.execute({
      kind: "start",
      cwd: h.app.dir,
      prompt: `ordinary ${i}`,
      worktree: `ordinary-${i}`,
      profile,
    });
    assertEquals(started.status, "succeeded", JSON.stringify(started));
  }
  await settle();
}

Deno.test("a run the user started keeps its spare; one helm started by itself gives way", async () => {
  const mine = await spareHost();
  try {
    const started = await mine.execute({
      kind: "spend-spare",
      profile: "~/.claude-b",
    });
    assertEquals(started.status, "succeeded", JSON.stringify(started));
    await fillWithOrdinary(mine, "~/.claude-b");
    const spawned = await mine.driver.tool(
      started.sessionId!,
      "spawn_session",
      { prompt: "do item 1", worktree: "item-1" },
    );
    assertEquals(spawned.isError, false, spawned.text);
  } finally {
    await mine.host.stop();
    mine.app.remove();
  }

  const auto = await spareHost();
  try {
    await auto.execute({ kind: "set-spare-auto", on: true });
    auto.host.checkSpareRuns();
    // The run has begun once its session is there: its worktree takes git
    // a moment to make.
    await until(() =>
      auto.host.describe().spareRuns.some((run) =>
        auto.host.listSessions().some((session) => session.id === run.rootId)
      )
    );
    const [run] = auto.host.describe().spareRuns;
    assertEquals(run.startedBy, "auto");
    // Room left: its spender may still start a child.
    const first = await auto.driver.tool(run.rootId, "spawn_session", {
      prompt: "do item 1",
      worktree: "item-1",
    });
    assertEquals(first.isError, false, first.text);
    await fillWithOrdinary(auto, run.profile);
    const second = await auto.driver.tool(run.rootId, "spawn_session", {
      prompt: "do item 2",
      worktree: "item-2",
    });
    assertEquals(second.isError, true, second.text);
    assertStringIncludes(second.text, "gives way");
  } finally {
    await auto.host.stop();
    auto.app.remove();
  }
});
