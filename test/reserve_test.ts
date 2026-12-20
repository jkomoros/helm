import { assert, assertEquals } from "@std/assert";
import { join } from "node:path";
import { homedir } from "node:os";
import { handoffReserves, resolveConfig } from "../src/config.ts";
import { DEFAULT_BUS_CONFIG } from "../src/host/bus.ts";
import { AgentHost } from "../src/host/host.ts";
import {
  claudeSpendsCredits,
  codexSpendsCredits,
} from "../src/host/overage.ts";
import { Store } from "../src/host/store.ts";
import type { OverageEvent } from "../src/host/types.ts";
import { parseClientMessage } from "../src/web/protocol.ts";
import { claudeEvents, FakeDriver } from "./fake-driver.ts";

const cwd = Deno.makeTempDirSync({ prefix: "helm-test-" });
globalThis.addEventListener("unload", () => Deno.removeSync(cwd));

async function rig(
  {
    store = new Store(":memory:"),
    defaultProfile = "~/.claude",
    resumeInterrupted = false,
  }: {
    store?: Store;
    defaultProfile?: string;
    resumeInterrupted?: boolean;
  } = {},
) {
  const claude = new FakeDriver("claude");
  const codex = new FakeDriver("codex");
  let next = store.listSessions().length * 100;
  const host = new AgentHost({
    store,
    drivers: [claude, codex],
    config: {
      profiles: ["~/.claude-spare", "~/.claude", "~/.claude-second"],
      defaultProfile,
      defaultMode: "auto",
      codexProfiles: ["~/.codex", "~/.codex-spare"],
      defaultCodexProfile: "~/.codex",
      reserveProfiles: ["~/.claude-spare", "~/.codex-spare"],
      defaultSandbox: false,
      idleReleaseMinutes: 0,
      nameSessions: false,
      resumeInterrupted,
      bus: DEFAULT_BUS_CONFIG,
    },
    newId: () => `id-${++next}`,
    resolveRepo: (dir) => ({ repoRoot: dir, externalGitDir: null }),
  });
  await host.start();
  let commands = next;
  const execute = (
    command: { kind: string; [key: string]: unknown },
    issuedBy = "alice",
  ) => host.execute({ id: `c-${++commands}`, issuedBy, ...command } as never);
  return {
    host,
    store,
    claude,
    codex,
    execute,
    session: (id: string) =>
      host.listSessions().find((session) => session.id === id)!,
    overage: (id: string) =>
      host.eventsAfter(id, 0).filter((event) => event.kind === "helm.overage")
        .map((event) => (event.native as OverageEvent).action),
    async start(fields: Record<string, unknown> = {}) {
      const receipt = await execute({
        kind: "start",
        cwd,
        prompt: "fix the build",
        trustDirectory: true,
        ...fields,
      });
      assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
      return receipt.sessionId!;
    },
  };
}

// What a real Claude profile with extra usage turned off by its org reports
// (helm's log, 2026-12-15), and what one spending it would.
const disabled = {
  status: "allowed",
  resetsAt: 1797000000,
  rateLimitType: "seven_day",
  overageStatus: "rejected",
  overageDisabledReason: "org_level_disabled",
  isUsingOverage: false,
};
const spending = {
  status: "allowed",
  resetsAt: 1797000000,
  rateLimitType: "seven_day",
  overageStatus: "allowed",
  isUsingOverage: true,
};
const overageEvent = (info: Record<string, unknown>) => ({
  type: "rate_limit_event",
  rate_limit_info: info,
});

Deno.test("Claude's reports are read for usage credits being spent", () => {
  assertEquals(claudeSpendsCredits(disabled), false);
  assertEquals(claudeSpendsCredits({ status: "allowed" }), false);
  assertEquals(claudeSpendsCredits(spending), true);
  assertEquals(
    claudeSpendsCredits({ status: "allowed", overageInUse: true }),
    true,
  );
  assertEquals(
    claudeSpendsCredits({ status: "allowed", rateLimitType: "overage" }),
    true,
  );
  assertEquals(
    claudeSpendsCredits({ status: "rejected", rateLimitType: "overage" }),
    false,
  );
  // The plan's own window is used up, and extra usage would carry on.
  assertEquals(
    claudeSpendsCredits({
      status: "rejected",
      rateLimitType: "five_hour",
      overageStatus: "allowed_warning",
    }),
    true,
  );
  // Used up, and nothing more to spend: a plain limit.
  assertEquals(
    claudeSpendsCredits({ status: "rejected", overageStatus: "rejected" }),
    false,
  );
});

Deno.test("Codex's reports are read for credits being spent", () => {
  const window = (usedPercent: number) => ({
    usedPercent,
    windowDurationMins: 300,
    resetsAt: 1,
  });
  const credits = { hasCredits: true, unlimited: false, balance: "5" };
  assertEquals(
    codexSpendsCredits({ primary: window(40), credits }),
    false,
  );
  assertEquals(codexSpendsCredits({ primary: window(100), credits }), true);
  assertEquals(
    codexSpendsCredits({
      primary: window(90),
      credits,
      rateLimitReachedType: "rate_limit_reached",
    }),
    true,
  );
  assertEquals(
    codexSpendsCredits({
      primary: window(100),
      credits: { hasCredits: false, unlimited: false, balance: "0" },
    }),
    false,
  );
  assertEquals(codexSpendsCredits({ primary: window(100) }), false);
});

Deno.test("reserve profiles come from the config and Claude Account Handoff", () => {
  const dir = Deno.makeTempDirSync();
  try {
    const handoff = join(dir, "config.json");
    Deno.writeTextFileSync(
      handoff,
      JSON.stringify({
        profilePriorities: { "claude-spare": 100, "claude-second": 0 },
        usageExcludedProfiles: ["claude"],
      }),
    );
    assertEquals(handoffReserves(handoff), ["~/.claude-spare"]);
    assertEquals(handoffReserves(join(dir, "missing.json")), []);
    const config = resolveConfig(
      {
        profiles: ["~/.claude-second", "~/.claude-spare"],
        codexProfiles: ["~/.codex"],
        reserveProfiles: [join(homedir(), ".codex")],
        claudeExecutable: "claude",
        codexExecutable: "codex",
        antigravityExecutable: "agy",
      },
      "/x",
      handoff,
    );
    assertEquals(config.reserveProfiles, ["~/.codex", "~/.claude-spare"]);
    // A profile helm does not offer is not made one by the other tool.
    const other = resolveConfig(
      { profiles: ["~/.claude-second"], codexProfiles: ["~/.codex"] },
      "/x",
      handoff,
    );
    assertEquals(other.reserveProfiles, []);
  } finally {
    Deno.removeSync(dir, { recursive: true });
  }
});

Deno.test("a reserve profile is never the default, even when the config names it", async () => {
  const { host, claude, start, session } = await rig({
    defaultProfile: "~/.claude-spare",
  });
  const [claudeInfo, codexInfo] = host.describe().providers;
  assertEquals(claudeInfo.defaultProfile, "~/.claude");
  assertEquals(claudeInfo.reserveProfiles, ["~/.claude-spare"]);
  assertEquals(codexInfo.defaultProfile, "~/.codex");
  assertEquals(codexInfo.reserveProfiles, ["~/.codex-spare"]);
  // A session that names no profile lands on the default.
  const id = await start();
  assertEquals(session(id).profile, "~/.claude");
  assert(claude.calls.some((call) => call.method === "startSession"));
  await host.stop();
});

Deno.test("a reserve profile is used only on the human's explicit yes", async () => {
  const { host, claude, execute, start, session } = await rig();
  const base = {
    kind: "start",
    cwd,
    prompt: "hi",
    trustDirectory: true,
    profile: "~/.claude-spare",
  };
  const refused = await execute(base);
  assertEquals(refused.status, "failed");
  assertEquals(refused.error?.code, "reserve-profile");
  assertEquals(
    refused.error?.message,
    "~/.claude-spare is a reserve account, used only with your permission.",
  );
  // Not at an agent's word, nor helm's.
  for (const issuedBy of ["session:other", "helm"]) {
    const receipt = await execute({ ...base, useReserve: true }, issuedBy);
    assertEquals(receipt.error?.code, "reserve-profile");
  }
  assertEquals(claude.calls, []);
  assertEquals(host.listSessions(), []);

  const id = await start({ profile: "~/.claude-spare", useReserve: true });
  assertEquals(session(id).profile, "~/.claude-spare");
  // Messages to a session already there need no new yes.
  claude.emit(id, claudeEvents.result());
  const prompt = await execute({ kind: "prompt", sessionId: id, text: "go" });
  assertEquals(prompt.status, "succeeded");

  // Moving there asks the same.
  const other = await start();
  claude.emit(other, claudeEvents.result());
  const move = {
    kind: "move",
    sessionId: other,
    profile: "~/.claude-spare",
  };
  assertEquals((await execute(move)).error?.code, "reserve-profile");
  assertEquals(session(other).profile, "~/.claude");
  const moved = await execute({ ...move, useReserve: true });
  assertEquals(moved.status, "succeeded", JSON.stringify(moved));
  assertEquals(session(other).profile, "~/.claude-spare");
  // To another provider, its default is not a reserve one.
  const across = await execute({
    kind: "move",
    sessionId: other,
    provider: "codex",
    trustDirectory: true,
  });
  assertEquals(across.status, "succeeded", JSON.stringify(across));
  assertEquals(session(other).profile, "~/.codex");
  await host.stop();
});

Deno.test("the page's yes reaches the host only as the user's", () => {
  const message = parseClientMessage(
    JSON.stringify({
      type: "command",
      command: {
        id: "1",
        kind: "start",
        cwd: "/x",
        prompt: "hi",
        profile: "~/.claude-spare",
        useReserve: true,
      },
    }),
    "alice",
  );
  assert(message.type === "command" && message.command.kind === "start");
  assertEquals(message.command.useReserve, true);
  const answer = parseClientMessage(
    JSON.stringify({
      type: "command",
      command: {
        id: "2",
        kind: "answer-overage",
        sessionId: "s",
        decision: "allow",
      },
    }),
    "alice",
  );
  assert(answer.type === "command");
  assertEquals(answer.command, {
    id: "2",
    issuedBy: "alice",
    kind: "answer-overage",
    sessionId: "s",
    decision: "allow",
  });
});

Deno.test("a child of a session on a reserve profile runs on the default", async () => {
  const { host, claude, start, session } = await rig();
  const parent = await start({
    profile: "~/.claude-spare",
    useReserve: true,
  });
  const outcome = await claude.tool(parent, "spawn_session", {
    prompt: "do the part",
  });
  assertEquals(outcome.isError, false, outcome.text);
  const child = host.listSessions().find((one) => one.parentId === parent)!;
  assertEquals(session(child.id).profile, "~/.claude");
  await host.stop();
});

Deno.test("a session that starts spending usage credits is stopped and held", async () => {
  const { host, claude, execute, start, session, overage } = await rig();
  const id = await start();
  claude.emit(id, claudeEvents.init());
  // Extra usage turned off: nothing happens.
  claude.emit(id, overageEvent(disabled));
  assertEquals(session(id).overage, null);
  assertEquals(session(id).status, "working");

  claude.emit(id, overageEvent(spending));
  assertEquals(session(id).overage, "held");
  assertEquals(session(id).status, "waiting");
  assertEquals(
    session(id).statusDetail,
    "This session started using usage credits (extra usage). Allow it for " +
      "this session?",
  );
  assertEquals(claude.calls.at(-1), { method: "cancel", id });
  assertEquals(overage(id), ["held"]);
  const held = host.eventsAfter(id, 0).at(-1)!;
  assertEquals((held.native as OverageEvent).signal, spending);
  // The interrupted turn's end does not make it look idle.
  claude.emit(id, claudeEvents.result());
  assertEquals(session(id).status, "waiting");
  // Another report changes nothing, and stops nothing twice.
  claude.emit(id, overageEvent(spending));
  assertEquals(overage(id), ["held"]);
  assertEquals(
    claude.calls.filter((call) => call.method === "cancel").length,
    1,
  );

  // Nothing reaches it until the human answers.
  const prompt = await execute({ kind: "prompt", sessionId: id, text: "go" });
  assertEquals(prompt.error?.code, "overage-held");
  // Only the human answers.
  const agent = await execute(
    { kind: "answer-overage", sessionId: id, decision: "allow" },
    "session:other",
  );
  assertEquals(agent.error?.code, "not-the-user");
  assertEquals(session(id).overage, "held");

  claude.calls = [];
  const allowed = await execute({
    kind: "answer-overage",
    sessionId: id,
    decision: "allow",
  });
  assertEquals(allowed.status, "succeeded", JSON.stringify(allowed));
  assertEquals(session(id).overage, "allowed");
  assertEquals(session(id).status, "working");
  assertEquals(overage(id), ["held", "allowed"]);
  const resumed = claude.calls.at(-1)!;
  assert(resumed.method === "prompt");
  assert(resumed.input.text.includes("allowed this session to use usage"));

  // Allowed is remembered: the next report stops nothing.
  claude.emit(id, overageEvent(spending));
  assertEquals(session(id).status, "working");
  assertEquals(claude.calls.filter((call) => call.method === "cancel"), []);
  claude.emit(id, claudeEvents.result());
  assertEquals(
    (await execute({ kind: "prompt", sessionId: id, text: "more" })).status,
    "succeeded",
  );
  // Answering again is refused: there is nothing to answer.
  assertEquals(
    (await execute({ kind: "answer-overage", sessionId: id, decision: "deny" }))
      .error?.code,
    "not-held",
  );
  await host.stop();
});

Deno.test("denied, a session stays stopped; moved to another account, it starts afresh", async () => {
  const { host, claude, execute, start, session, overage } = await rig();
  const id = await start();
  claude.emit(id, overageEvent(spending));
  claude.calls = [];
  const denied = await execute({
    kind: "answer-overage",
    sessionId: id,
    decision: "deny",
  });
  assertEquals(denied.status, "succeeded");
  assertEquals(session(id).overage, null);
  assertEquals(session(id).status, "idle");
  assertEquals(overage(id), ["held", "denied"]);
  assertEquals(claude.calls, []);
  // The human can send it something, and it is stopped again on the next sign.
  claude.calls = [];
  await execute({ kind: "prompt", sessionId: id, text: "try again" });
  claude.emit(id, overageEvent(spending));
  assertEquals(session(id).overage, "held");

  // Moved to another account while held, it carries on there, with nothing
  // allowed yet.
  const moved = await execute({
    kind: "move",
    sessionId: id,
    profile: "~/.claude-second",
  });
  assertEquals(moved.status, "succeeded", JSON.stringify(moved));
  assertEquals(session(id).overage, null);
  assertEquals(session(id).profile, "~/.claude-second");
  await host.stop();
});

Deno.test("a Codex session spending credits is held the same way", async () => {
  const { host, codex, start, session } = await rig();
  const id = await start({ provider: "codex" });
  codex.emit(id, {
    method: "account/rateLimits/updated",
    params: {
      rateLimits: {
        limitId: "codex",
        primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: 1 },
        secondary: null,
        credits: { hasCredits: true, unlimited: false, balance: "12" },
        rateLimitReachedType: null,
      },
    },
  });
  assertEquals(session(id).overage, "held");
  assertEquals(session(id).status, "waiting");
  assertEquals(codex.calls.at(-1), { method: "cancel", id });
  await host.stop();
});

Deno.test("a held session stays held across a restart, and is not resumed", async () => {
  const store = new Store(":memory:");
  const first = await rig({ store });
  const id = await first.start();
  first.claude.emit(id, overageEvent(spending));
  await first.host.stop();

  const second = await rig({ store, resumeInterrupted: true });
  assertEquals(second.session(id).overage, "held");
  assertEquals(second.session(id).status, "waiting");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assertEquals(
    second.claude.calls.filter((call) =>
      call.method === "prompt" || call.method === "startSession"
    ),
    [],
  );
  await second.host.stop();
});

Deno.test("a session that names no profile starts on the least used everyday one", async () => {
  const { host, store, start, session } = await rig();
  const later = Math.floor(Date.now() / 1000) + 3600;
  const write = (profile: string, utilization: number) =>
    store.writeLimit({
      profile,
      window: "five_hour",
      status: "allowed",
      utilization,
      resetsAt: later,
    });
  write("~/.claude-spare", 0);
  write("~/.claude", 0.6);
  write("~/.claude-second", 0.2);
  write("~/.codex", 0.9);
  write("~/.codex-spare", 0);
  const id = await start();
  assertEquals(session(id).profile, "~/.claude-second");
  // Codex's one everyday profile, however used; never its reserve.
  const other = await start({ provider: "codex" });
  assertEquals(session(other).profile, "~/.codex");
  // Named, a profile stands.
  const named = await start({ profile: "~/.claude" });
  assertEquals(session(named).profile, "~/.claude");
  await host.stop();
});

Deno.test("a child of a session on a reserve profile runs on the least used", async () => {
  const { host, store, claude, start, session } = await rig();
  for (
    const [profile, utilization] of [["~/.claude", 0.7], [
      "~/.claude-second",
      0.5,
    ]] as const
  ) {
    store.writeLimit({
      profile,
      window: "seven_day",
      status: "allowed",
      utilization,
      resetsAt: Math.floor(Date.now() / 1000) + 3600,
    });
  }
  const parent = await start({
    profile: "~/.claude-spare",
    useReserve: true,
  });
  const outcome = await claude.tool(parent, "spawn_session", {
    prompt: "do the part",
  });
  assertEquals(outcome.isError, false, outcome.text);
  const child = host.listSessions().find((one) => one.parentId === parent)!;
  assertEquals(session(child.id).profile, "~/.claude-second");
  await host.stop();
});

Deno.test("a child goes to a signed-in profile with no figures before a used one", async () => {
  const { host, store, claude, start, session } = await rig({
    defaultProfile: "~/.claude",
  });
  const parent = await start({ profile: "~/.claude" });
  store.writeLimit({
    profile: "~/.claude",
    window: "five_hour",
    status: "allowed",
    utilization: 0.04,
    resetsAt: Math.floor(Date.now() / 1000) + 3600,
  });
  // Asked after ~/.claude-second, its provider names its account.
  await host.execute({
    id: "check",
    kind: "check-profile",
    profile: "~/.claude-second",
    issuedBy: "local",
  });
  const outcome = await claude.tool(parent, "spawn_session", {
    prompt: "do the part",
  });
  assertEquals(outcome.isError, false, outcome.text);
  const child = host.listSessions().find((one) => one.parentId === parent)!;
  assertEquals(session(child.id).profile, "~/.claude-second");
  await host.stop();
});

Deno.test("a child on its parent's provider runs on the least used everyday profile", async () => {
  const { host, store, claude, start, session } = await rig();
  const later = Math.floor(Date.now() / 1000) + 3600;
  const write = (profile: string, utilization: number) =>
    store.writeLimit({
      profile,
      window: "five_hour",
      status: "allowed",
      utilization,
      resetsAt: later,
    });
  const parent = await start({ profile: "~/.claude" });
  // The reserve one has the most room, and is still never picked.
  write("~/.claude-spare", 0);
  write("~/.claude", 0.6);
  write("~/.claude-second", 0.2);
  const spawn = async () => {
    const before = new Set(host.listSessions().map((one) => one.id));
    const outcome = await claude.tool(parent, "spawn_session", {
      prompt: "do the part",
    });
    assertEquals(outcome.isError, false, outcome.text);
    const child = host.listSessions().find((one) =>
      one.parentId === parent && !before.has(one.id)
    )!;
    return session(child.id).profile;
  };
  assertEquals(await spawn(), "~/.claude-second");
  // Picked afresh at each spawn: the parent's own, once it has more room.
  write("~/.claude", 0.1);
  assertEquals(await spawn(), "~/.claude");
  // Equal usage: while ~/.claude has two active turns and ~/.claude-second
  // has one, the next spawn spreads to ~/.claude-second; once active load
  // ties too (2 each), the tie goes to the configured default.
  write("~/.claude-second", 0.1);
  assertEquals(await spawn(), "~/.claude-second");
  assertEquals(await spawn(), "~/.claude");
  await host.stop();
});

Deno.test("with no figures, a child runs on the configured default, not its parent's", async () => {
  const { host, claude, start, session } = await rig({
    defaultProfile: "~/.claude-second",
  });
  // Nor any login: one known signed in with no figures would count as unused.
  claude.account = null;
  const parent = await start({ profile: "~/.claude" });
  const outcome = await claude.tool(parent, "spawn_session", {
    prompt: "do the part",
  });
  assertEquals(outcome.isError, false, outcome.text);
  const child = host.listSessions().find((one) => one.parentId === parent)!;
  assertEquals(session(child.id).profile, "~/.claude-second");
  await host.stop();
});
