import { assert, assertEquals } from "@std/assert";
import {
  burnReport,
  type BurnSession,
  climbs,
  starterOf,
  TallyBuilder,
  topTier,
} from "../src/host/spend.ts";
import { pct, rowFigure, starterParts } from "../src/client/spend-view.ts";

const result = (input: number) => ({
  usage: {
    inputTokens: input,
    outputTokens: 0,
    cachedReadTokens: 0,
    cachedWriteTokens: 0,
  },
});

const act = (digest: string) => ({ heldAct: { digest, toolName: "Shell" } });

function session(
  id: string,
  extra: Partial<BurnSession> = {},
): BurnSession {
  return {
    id,
    title: `Session ${id}`,
    provider: "antigravity",
    profile: "~/.gemini",
    model: "gemini-high",
    parentId: null,
    status: "idle",
    archived: false,
    ...extra,
  };
}

Deno.test("spend: what started a turn", () => {
  assertEquals(starterOf("helm.resumed", {}), "restart");
  assertEquals(starterOf("helm.bus.delivered", {}), "agent");
  assertEquals(starterOf("helm.wait-end", {}), "wake");
  assertEquals(
    starterOf("helm.prompt", { origin: { kind: "human" }, issuedBy: "local" }),
    "you",
  );
  assertEquals(
    starterOf("helm.prompt", {
      origin: { kind: "system", reason: "spare-quota" },
      issuedBy: "helm",
    }),
    "dream",
  );
  assertEquals(starterOf("result", {}), null);
});

Deno.test("spend: a tally puts each turn's spend under what started it", () => {
  const tally = new TallyBuilder("a", "antigravity", "agent");
  tally.add("result", result(100));
  tally.add("helm.resumed", {});
  tally.add("result", result(300));
  for (let i = 0; i < 3; i++) tally.add("helm.held_act", act("d1"), "merge");
  tally.add("helm.held_act", act("d2"), "other");
  const built = tally.build();
  assertEquals(built.byStarter, { agent: 100, restart: 300 });
  assertEquals(built.reasked, 3);
  assertEquals(built.reaskedWhat, "merge");
});

Deno.test("spend: climbs count rises since the start, not resets", () => {
  const at = (h: number) => h * 3_600_000;
  const samples = [
    {
      profile: "p",
      window: "seven_day",
      utilization: 0.1,
      resetsAt: 0,
      at: at(0),
    },
    {
      profile: "p",
      window: "seven_day",
      utilization: 0.2,
      resetsAt: 0,
      at: at(2),
    },
    {
      profile: "p",
      window: "seven_day",
      utilization: 0.05,
      resetsAt: 0,
      at: at(3),
    },
    {
      profile: "p",
      window: "seven_day",
      utilization: 0.15,
      resetsAt: 0,
      at: at(4),
    },
  ];
  // From hour 1: 0.1 (0.1→0.2), the reset, then 0.1.
  const climb = climbs(samples, at(1), at(5)).get("p")!;
  assert(Math.abs(climb - 0.2) < 1e-9);
});

Deno.test("spend: shares, families, the week and the flags", () => {
  const sessions = [
    session("root", { title: "Root" }),
    session("kid", { parentId: "root", model: "gemini-neon-xhigh" }),
    session("solo"),
  ];
  const tallies = [
    { sessionId: "root", byStarter: { you: 100 }, reasked: 0 },
    {
      sessionId: "kid",
      byStarter: { agent: 300, restart: 400 },
      reasked: 5,
      reaskedWhat: "gh pr merge 1",
    },
    { sessionId: "solo", byStarter: { agent: 200 }, reasked: 0 },
  ];
  const report = burnReport({
    sessions,
    tallies,
    climbs: new Map([["~/.gemini", 0.5]]),
    since: 0,
    until: 1,
  });
  const [gemini] = report.providers;
  assertEquals(gemini.burn, 1000);
  assertEquals(gemini.week, 0.5);
  assertEquals(gemini.sessions[0].sessionId, "kid");
  assertEquals(gemini.sessions[0].share, 0.7);
  assertEquals(gemini.sessions[0].week, 0.35);
  assertEquals(gemini.families.map((f) => [f.sessionId, f.sessions]), [
    ["root", 2],
    ["solo", 1],
  ]);
  assertEquals(gemini.families[0].burn, 800);
  assertEquals(gemini.flags.map((flag) => flag.kind), [
    "restarts",
    "reasked",
    "top-tier",
  ]);
});

Deno.test("spend: top tier is the effort suffix", () => {
  assert(topTier("gemini-4-neon-xhigh"));
  assert(topTier("gpt-x-max"));
  assert(!topTier("gemini-4-neon-high"));
  assert(!topTier("claude-opus-5-5"));
  assert(!topTier(null));
});

Deno.test("spend: the panel's figures", () => {
  assertEquals(pct(0.004), "<1%");
  assertEquals(pct(0.38), "38%");
  assertEquals(
    starterParts({ agent: 50, restart: 40, you: 9, helm: 0.5 }, 99.5).map((
      part,
    ) => part.starter),
    ["agent", "restart", "you"],
  );
  assertEquals(
    rowFigure({
      sessionId: "a",
      title: "A",
      burn: 1,
      share: 0.5,
      week: 0.12,
      byStarter: {},
      sessions: 1,
      model: null,
      status: "idle",
      archived: false,
    }),
    "50% · ~12% of a week",
  );
});

Deno.test("spend: the store reads a day of a session's metered events", async () => {
  const { Store } = await import("../src/host/store.ts");
  const store = new Store(":memory:");
  store.createSession({
    id: "g",
    provider: "antigravity",
    title: "g",
    cwd: "/tmp",
    repoRoot: "/tmp",
    profile: "~/.gemini",
    mode: "auto",
    sandbox: true,
    sandboxWritePaths: [],
  });
  const event = (kind: string, native: Record<string, unknown>) => ({
    source: "helm" as const,
    kind,
    role: "system" as const,
    text: null,
    toolName: null,
    toolUseId: null,
    parentToolUseId: null,
    native,
  });
  store.appendEvent("g", event("helm.resumed", {}));
  store.appendEvent("g", event("result", { ...result(42), big: "x" }));
  const since = new Date(Date.now() - 60_000).toISOString();
  const read = store.burnEvents(since, ["result", "helm.resumed"], [
    "helm.resumed",
  ]);
  const { events } = read.get("g")!;
  assertEquals(events.map((e) => e.kind), ["helm.resumed", "result"]);
  const tally = new TallyBuilder("g", "antigravity", null);
  for (const e of events) tally.add(e.kind, e.native, e.text);
  assertEquals(tally.build().byStarter, { restart: 42 });
  // Only what the meter reads is kept.
  assertEquals("big" in events[1].native, false);
});
