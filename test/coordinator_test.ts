import { assert, assertEquals } from "@std/assert";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import {
  burnOf,
  burnOfEvents,
  type Coordinated,
  COORDINATOR_KIND,
  DEFAULT_COORDINATOR_CONFIG,
  judgePrompt,
  parseVerdict,
} from "../src/host/coordinator.ts";
import type { Command } from "../src/host/types.ts";
import { resolveConfig } from "../src/config.ts";
import { claudeEvents, codexEvents, FakeDriver } from "./fake-driver.ts";

const cwd = Deno.makeTempDirSync({ prefix: "helm-coordinator-" });
globalThis.addEventListener("unload", () => Deno.removeSync(cwd));

// The meter

Deno.test("burn: Claude input and cache per message, output at turn end", () => {
  const call = claudeEvents.call("hi", {
    input: 1000,
    cacheRead: 10_000,
    cacheWrite: 400,
  });
  // 1000 + 0.1 × 10000 + 1.25 × 400; the message's output is not counted.
  assertEquals(burnOf("claude", "assistant", call).burn, 2500);
  const end = { ...claudeEvents.result(), usage: { output_tokens: 200 } };
  assertEquals(burnOf("claude", "result", end).burn, 1000);
  assertEquals(burnOf("claude", "result", claudeEvents.result()).burn, 0);
});

Deno.test("burn: a Claude message repeated per content block counts once", () => {
  const block = (text: string) => ({
    type: "assistant",
    message: {
      id: "msg-1",
      content: [{ type: "text", text }],
      usage: { input_tokens: 100, output_tokens: 1 },
    },
  });
  const events = [block("a"), block("b"), block("c")].map((native) => ({
    kind: "assistant",
    native,
  }));
  assertEquals(burnOfEvents("claude", events), 100);
});

Deno.test("burn: Codex's last call; Antigravity's turn at its end", () => {
  // inputTokens 900, outputTokens 100, nothing cached: 900 + 500.
  assertEquals(
    burnOf(
      "codex",
      "thread/tokenUsage/updated",
      codexEvents.tokenUsage("t", 1000, null),
    )
      .burn,
    1400,
  );
  assertEquals(
    burnOf("antigravity", "acp.usage_update", { update: { used: 5 } }).burn,
    0,
  );
  // 1000 fresh + 0.1 × 20000 cached + 5 × 100 output.
  assertEquals(
    burnOf("antigravity", "result", {
      stopReason: "end_turn",
      usage: {
        inputTokens: 1000,
        outputTokens: 100,
        cachedReadTokens: 20_000,
        cachedWriteTokens: 0,
        thoughtTokens: 60,
        totalTokens: 21_100,
      },
    }).burn,
    3500,
  );
});

Deno.test("burn: a Codex report sent again unchanged counts once", () => {
  const report = codexEvents.tokenUsage("t", 1000, null);
  const events = [report, report].map((native) => ({
    kind: "thread/tokenUsage/updated",
    native,
  }));
  assertEquals(burnOfEvents("codex", events), 1400);
});

Deno.test("the judge's answer is read, or is unknown", () => {
  assertEquals(
    parseVerdict(
      'Sure. {"verdict": "wasteful", "reason": "Looping on one test.", "advice": "Stop."}',
    ),
    { verdict: "wasteful", reason: "Looping on one test.", advice: "Stop." },
  );
  // Advice is kept only with "wasteful".
  assertEquals(
    parseVerdict(
      '{"verdict": "fine", "reason": "Big refactor.", "advice": "x"}',
    ),
    { verdict: "fine", reason: "Big refactor." },
  );
  // Polling, who polls and the wait that would replace it, with "wasteful".
  assertEquals(
    parseVerdict(
      '{"verdict": "wasteful", "reason": "Polls CI.", "polling": true, ' +
        '"pollers": ["Ship it", 3], "waitFor": "pr acme/app#12 merged"}',
    ),
    {
      verdict: "wasteful",
      reason: "Polls CI.",
      polling: true,
      pollers: ["Ship it"],
      waitFor: "pr acme/app#12 merged",
    },
  );
  assertEquals(
    parseVerdict('{"verdict": "fine", "reason": "Ok.", "polling": true}'),
    { verdict: "fine", reason: "Ok." },
  );
  assertEquals(parseVerdict("no idea").verdict, "unknown");
  assertEquals(
    parseVerdict('{"verdict": "maybe", "reason": "?"}').verdict,
    "unknown",
  );
});

Deno.test("the judge is shown the ask, the spend and the repeats, fenced", () => {
  const prompt = judgePrompt({
    asked: { first: "Fix the typo in README", latest: null },
    burn: 6_200_000,
    sessions: [{
      title: "Typo",
      provider: "claude",
      status: "working",
      burn: 6_200_000,
      tools: [
        "Bash deno task test",
        "Bash deno task test",
        "Bash deno task test",
      ],
      said: ["Running the tests again."],
    }],
  });
  assert(prompt.includes("Fix the typo in README"));
  assert(prompt.includes("6.2M"));
  assert(prompt.includes("Most repeated call: 3× Bash deno task test"));
  assert(prompt.indexOf("<transcript>") < prompt.indexOf("## Typo"));
});

Deno.test("config: coordinator defaults, and typos are errors", () => {
  const of = (raw: Record<string, unknown>) =>
    resolveConfig(raw, "/tmp").coordinator;
  assertEquals(of({}), DEFAULT_COORDINATOR_CONFIG);
  assertEquals(of({ coordinator: { hotBurn: 100 } }).hotBurn, 100);
  let threw = false;
  try {
    of({ coordinator: { hotburn: 100 } });
  } catch {
    threw = true;
  }
  assert(threw);
});

// In the host

async function rig(hotBurn = 1000) {
  const driver = new FakeDriver();
  let next = 0;
  const store = new Store(":memory:");
  const host = new AgentHost({
    store,
    drivers: [driver],
    config: {
      profiles: ["~/.claude"],
      defaultProfile: "~/.claude",
      defaultMode: "auto",
      defaultSandbox: true,
      idleReleaseMinutes: 0,
      nameSessions: false,
      coordinator: { enabled: true, hotBurn, model: "haiku" },
    },
    newId: () => `id-${++next}`,
    resolveRepo: (dir) => ({ repoRoot: dir, externalGitDir: "/repo/.git" }),
  });
  await host.start();
  let commands = 0;
  const run = async (command: Record<string, unknown>) =>
    await host.execute(
      { id: `c-${++commands}`, issuedBy: "local", ...command } as Command,
    );
  const receipt = await run({
    kind: "start",
    trustDirectory: true,
    cwd,
    prompt: "Fix the typo in README",
  });
  const id = receipt.sessionId!;
  driver.emit(id, claudeEvents.init());
  const session = () => host.listSessions().find((s) => s.id === id)!;
  const looks = () =>
    host.eventsAfter(id, 0).filter((e) => e.kind === COORDINATOR_KIND).map(
      (e) => e.native as Coordinated,
    );
  /** The judge's session, the newest one helm made for the coordinator. */
  const judge = () =>
    host.listSessions().filter((s) =>
      s.role === "claims" && s.title.startsWith("Coordinator:")
    ).sort((a, b) => Number(a.id.slice(3)) - Number(b.id.slice(3))).at(-1);
  /** Spends `input` tokens in one call, mid-turn. */
  const spend = (input: number) =>
    driver.emit(
      id,
      claudeEvents.call("working", {
        input,
        cacheRead: 0,
        cacheWrite: 0,
      }),
    );
  /** The judge answers. */
  const answer = async (
    verdict: "fine" | "wasteful",
    reason: string,
    extra: Record<string, unknown> = {},
  ) => {
    const call = judge()!;
    driver.emit(
      call.id,
      claudeEvents.result(
        JSON.stringify({
          verdict,
          reason,
          advice: "Stop re-running it.",
          ...extra,
        }),
      ),
    );
    await settle();
  };
  return { host, driver, run, id, session, looks, judge, spend, answer };
}

/** Lets queued work (the judge's answer, a nudge, a stop) run. */
async function settle() {
  for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
}

Deno.test("below hotBurn nothing is judged", async () => {
  const r = await rig(1000);
  r.spend(400);
  r.spend(400);
  await settle();
  assertEquals(r.judge(), undefined);
  await r.host.stop();
});

Deno.test("past hotBurn it is judged once, then again at twice that", async () => {
  const r = await rig(1000);
  r.spend(1200);
  await settle();
  const first = r.judge();
  assert(first, "a judge was started");
  // More spend while it is judging starts no second look.
  r.spend(100);
  await settle();
  assertEquals(r.judge()!.id, first.id);
  await r.answer("fine", "A large refactor, going well.");
  assertEquals(r.looks(), [{
    type: "verdict",
    verdict: "fine",
    reason: "A large refactor, going well.",
    burn: 1200,
  }]);
  // The next look is at twice the spend it was looked at.
  r.spend(1000);
  await settle();
  assertEquals(r.judge()!.id, first.id);
  r.spend(200);
  await settle();
  assert(r.judge()!.id !== first.id);
  await r.host.stop();
});

const reasons = (host: AgentHost, id: string) =>
  host.eventsAfter(id, 0).filter((e) => e.kind === "helm.prompt").map((e) =>
    (e.native as { origin: { reason?: string } }).origin.reason
  );

Deno.test("first 'wasteful' nudges and flags; the second throttles and stops", async () => {
  const r = await rig(1000);
  r.spend(1200);
  await settle();
  await r.answer("wasteful", "Re-running the same test.");
  const nudge = r.host.eventsAfter(r.id, 0).filter((e) =>
    e.kind === "helm.prompt" &&
    (e.native as { origin: { reason?: string } }).origin.reason ===
      "coordinator"
  );
  assertEquals(nudge.length, 1);
  assert(String(nudge[0].text).includes("Re-running the same test."));
  const look = r.looks()[0];
  assertEquals(look.nudged, r.id);
  assertEquals(look.acted, "flagged");
  // The burn watch's flag: Needs you, with what the coordinator found.
  assertEquals(r.session().burn?.throttled, false);
  assert(r.session().burn!.detail.includes("Re-running the same test"));

  r.spend(2400);
  await settle();
  await r.answer("wasteful", "Still re-running it.");
  assertEquals(r.looks()[1].acted, "throttled");
  assertEquals(r.session().burn?.throttled, true);
  assertEquals(r.session().burn?.auto, true);
  const stop = r.host.eventsAfter(r.id, 0).filter((e) =>
    e.kind === "helm.interrupt"
  );
  assertEquals(stop.length, 1);
  assert(String(stop[0].text).startsWith("Stopped: helm throttled"));
  await r.host.stop();
});

Deno.test("lifting the throttle tells the stopped session to carry on", async () => {
  const r = await rig(1000);
  r.spend(1200);
  await settle();
  await r.answer("wasteful", "Looping.");
  r.spend(2400);
  await settle();
  await r.answer("wasteful", "Still looping.");
  // The stop ends its turn.
  r.driver.emit(r.id, claudeEvents.result("stopped"));
  assertEquals(r.session().status, "idle");
  const lifted = await r.run({ kind: "refill-bus-budget", sessionId: r.id });
  assertEquals(lifted.status, "succeeded");
  await settle();
  assertEquals(r.session().burn, undefined);
  assertEquals(
    reasons(r.host, r.id).filter((x) => x === "coordinator-release").length,
    1,
  );
  await r.host.stop();
});

Deno.test("Dismissing a flag starts the strikes over", async () => {
  const r = await rig(1000);
  r.spend(1200);
  await settle();
  await r.answer("wasteful", "Looping.");
  await r.run({ kind: "answer-burn", sessionId: r.id, throttle: false });
  r.spend(2400);
  await settle();
  await r.answer("wasteful", "Still looping.");
  // A first strike again: flagged, not throttled.
  assertEquals(r.looks()[1].acted, "flagged");
  assertEquals(r.session().burn?.throttled, false);
  await r.host.stop();
});

Deno.test("typing to the root starts a new request, and no 'carry on' for it", async () => {
  const r = await rig(1000);
  r.spend(1200);
  await settle();
  await r.answer("wasteful", "Looping.");
  r.spend(2400);
  await settle();
  await r.answer("wasteful", "Still looping.");
  r.driver.emit(r.id, claudeEvents.result("stopped"));
  await r.run({ kind: "prompt", sessionId: r.id, text: "Just the README." });
  await settle();
  assertEquals(r.session().burn, undefined);
  // What the user typed is what it goes on with.
  assertEquals(
    reasons(r.host, r.id).filter((x) => x === "coordinator-release").length,
    0,
  );
  // What was spent before is the old request's: 900 is not enough now.
  const judges = r.host.listSessions().filter((s) => s.role === "claims")
    .length;
  r.spend(900);
  await settle();
  assertEquals(
    r.host.listSessions().filter((s) => s.role === "claims").length,
    judges,
  );
  await r.host.stop();
});

const POLLING = {
  polling: true,
  waitFor: '{"kind":"pr","repo":"acme/app","number":12,"state":"merged"}',
};

Deno.test("polling is redirected to a wait, once, and never throttled", async () => {
  const r = await rig(1000);
  r.spend(1200);
  await settle();
  await r.answer("wasteful", "Parks 20m to check CI, over and over.", {
    ...POLLING,
    pollers: [r.session().title],
  });
  // Told in its turn, naming the wait; no "narrow the scope" nudge.
  const told = r.host.eventsAfter(r.id, 0).filter((e) =>
    e.kind === "helm.prompt"
  );
  assertEquals(reasons(r.host, r.id), [undefined, "coordinator-redirect"]);
  // The whole of it, as the agent was given it (the line shown is clipped).
  const text = JSON.stringify(told.at(-1)!.native);
  assert(text.includes("park_until"));
  assert(text.includes("number"));
  assert(text.includes("carry on with the rest of your work"));
  // The card: flagged, with who was redirected and by whom.
  const burn = r.session().burn!;
  assertEquals(burn.throttled, false);
  assertEquals(burn.redirect?.done.map((one) => one.sessionId), [r.id]);
  assertEquals(burn.redirect?.pending, []);
  assertEquals(burn.redirect?.by, "helm");
  assert(
    r.host.eventsAfter(r.id, 0).some((e) =>
      e.kind === "helm.coordinator.redirect"
    ),
  );

  // Still polling at the next look: no throttle, and not told twice.
  r.spend(2400);
  await settle();
  await r.answer("wasteful", "Still polling.", POLLING);
  assertEquals(r.session().burn?.throttled, false);
  assertEquals(
    reasons(r.host, r.id).filter((x) => x === "coordinator-redirect").length,
    1,
  );
  assertEquals(
    r.host.eventsAfter(r.id, 0).filter((e) => e.kind === "helm.interrupt"),
    [],
  );
  await r.host.stop();
});

Deno.test("an idle session parked on a timer is given the redirect as a turn", async () => {
  const r = await rig(1000);
  r.spend(1200);
  r.driver.emit(r.id, claudeEvents.result("parked 20m"));
  await settle();
  assertEquals(r.session().status, "idle");
  await r.answer("wasteful", "Re-parks to look at CI.", POLLING);
  // No poller named: the busiest, which is this one.
  assertEquals(r.session().status, "working");
  assertEquals(
    reasons(r.host, r.id).filter((x) => x === "coordinator-redirect").length,
    1,
  );
  await r.host.stop();
});

Deno.test("Redirect to wait on a throttled card lifts it and redirects", async () => {
  const r = await rig(1000);
  r.spend(1200);
  await settle();
  // The user throttled first; the look then finds polling, and only notes it.
  await r.run({ kind: "answer-burn", sessionId: r.id, throttle: true });
  await r.answer("wasteful", "Polls the PR.", {
    ...POLLING,
    pollers: [r.session().title],
  });
  const burn = r.session().burn;
  // The look started before the throttle: the burn watch flag was not
  // raised by it, so the throttle's card is the one shown.
  assertEquals(burn?.throttled, true);
  assertEquals(burn?.redirect?.pending.map((one) => one.sessionId), [r.id]);
  assertEquals(
    reasons(r.host, r.id).filter((x) => x === "coordinator-redirect").length,
    0,
  );
  const done = await r.run({ kind: "redirect-burn", sessionId: r.id });
  assertEquals(done.status, "succeeded");
  await settle();
  assertEquals(
    reasons(r.host, r.id).filter((x) => x === "coordinator-redirect").length,
    1,
  );
  assertEquals(r.session().burn, undefined);
  // Only the user's tap.
  const agent = await r.host.execute({
    id: "c-agent",
    issuedBy: "session:other",
    kind: "redirect-burn",
    sessionId: r.id,
  } as Command);
  assertEquals(agent.status, "failed");
  await r.host.stop();
});
