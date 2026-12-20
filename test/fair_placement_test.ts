import { assertEquals, assertRejects, assertThrows } from "@std/assert";
import { HelmApiError, HelmClient } from "../src/api/client.ts";
import { resolveConfig } from "../src/config.ts";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import type { ProfileLimit } from "../src/host/types.ts";
import { chooseProfile } from "../src/shared/usage.ts";
import { PageAssets } from "../src/web/assets.ts";
import { serve } from "../src/web/server.ts";
import { TokenStore } from "../src/web/tokens.ts";
import { FakeDriver } from "./fake-driver.ts";

const cwd = Deno.makeTempDirSync({ prefix: "helm-fair-" });
globalThis.addEventListener("unload", () => Deno.removeSync(cwd));

const NOW = Date.parse("2026-12-19T12:00:00Z");
// 6 days elapsed, 1 day left: 50% used projects to ~58% (~42% headroom).
const RESET = Math.floor(Date.parse("2026-12-20T12:00:00Z") / 1000);

function weekLimit(profile: string, utilization: number): ProfileLimit {
  return {
    profile,
    window: "seven_day",
    status: "allowed",
    utilization,
    resetsAt: RESET,
    rate: 0,
    updatedAt: "2026-12-19T12:00:00Z",
  };
}

Deno.test("chooseProfile spreads bursts across comparable accounts using activeByProfile", () => {
  const profiles = ["~/.claude-a", "~/.claude-b"];
  const limits = [weekLimit("~/.claude-a", 0.3), weekLimit("~/.claude-b", 0.3)];

  // Equal headroom, no active turns -> preferred wins.
  assertEquals(
    chooseProfile(profiles, limits, () => false, {
      preferred: "~/.claude-a",
      now: NOW,
      activeByProfile: {},
    })?.profile,
    "~/.claude-a",
  );

  // Once a has an active working turn, the next start spreads to b.
  assertEquals(
    chooseProfile(profiles, limits, () => false, {
      preferred: "~/.claude-a",
      now: NOW,
      activeByProfile: { "~/.claude-a": 1 },
    })?.profile,
    "~/.claude-b",
  );

  // Much higher headroom still beats a single active turn (70% vs 30% headroom).
  assertEquals(
    chooseProfile(
      profiles,
      [weekLimit("~/.claude-a", 0.3), weekLimit("~/.claude-b", 0.7)],
      () => false,
      {
        preferred: "~/.claude-a",
        now: NOW,
        activeByProfile: { "~/.claude-a": 1 },
      },
    )?.profile,
    "~/.claude-a",
  );

  // Fresh accounts with no usage yet also spread by active turn count.
  assertEquals(
    chooseProfile(profiles, [], () => false, {
      preferred: "~/.claude-a",
      now: NOW,
      activeByProfile: { "~/.claude-a": 1 },
    })?.profile,
    "~/.claude-b",
  );
});

Deno.test("chooseProfile enforces minHeadroom and skips accounts below the floor", () => {
  const profiles = ["~/.claude-a", "~/.claude-b"];
  // a has 15% headroom (85% used), b has 35% headroom (65% used).
  const limits = [
    weekLimit("~/.claude-a", 0.85),
    weekLimit("~/.claude-b", 0.65),
  ];

  // Floor 20%: skips a, picks b.
  assertEquals(
    chooseProfile(profiles, limits, () => false, {
      now: NOW,
      minHeadroom: 0.2,
    })?.profile,
    "~/.claude-b",
  );

  // Floor 40%: neither meets floor -> returns null.
  assertEquals(
    chooseProfile(profiles, limits, () => false, {
      now: NOW,
      minHeadroom: 0.4,
    }),
    null,
  );
});

Deno.test("workspaces config validates maxWorking, reserveHeadroom, slugs, and unknown keys", () => {
  const base = { profiles: ["~/.claude"], codexProfiles: ["~/.codex"] };
  const ok = resolveConfig(
    {
      ...base,
      workspaces: {
        "proj-a": { maxWorking: 2, reserveHeadroom: 0.25 },
      },
    },
    "/tmp",
    "/nonexistent",
    "/tmp",
  );
  assertEquals(ok.workspaces, {
    "proj-a": { maxWorking: 2, reserveHeadroom: 0.25 },
  });

  assertThrows(() =>
    resolveConfig(
      { ...base, workspaces: { "BAD/WS": { maxWorking: 1 } } },
      "/tmp",
      "/nonexistent",
      "/tmp",
    )
  );
  assertThrows(() =>
    resolveConfig(
      { ...base, workspaces: { "proj-a": { maxWorking: 0 } } },
      "/tmp",
      "/nonexistent",
      "/tmp",
    )
  );
  assertThrows(() =>
    resolveConfig(
      { ...base, workspaces: { "proj-a": { reserveHeadroom: 1 } } },
      "/tmp",
      "/nonexistent",
      "/tmp",
    )
  );
  assertThrows(() =>
    resolveConfig(
      { ...base, workspaces: { "proj-a": { unknownKey: true } } },
      "/tmp",
      "/nonexistent",
      "/tmp",
    )
  );
});

/**
 * The user's own first session in a directory, since archived: what trusts
 * the directory, which a token cannot do for itself.
 */
async function trustDirectory(host: AgentHost, dir: string) {
  const started = await host.execute({
    id: crypto.randomUUID(),
    issuedBy: "local",
    kind: "start",
    cwd: dir,
    prompt: "hello",
    trustDirectory: true,
  });
  await host.execute({
    id: crypto.randomUUID(),
    issuedBy: "local",
    kind: "archive",
    sessionId: started.sessionId!,
    archived: true,
  });
}

Deno.test("host + /api/v1 enforce burst spread, maxWorking, and reserveHeadroom per workspace", async () => {
  const dataDir = Deno.makeTempDirSync({ prefix: "helm-fair-data-" });
  const store = new Store(":memory:");
  const driver = new FakeDriver();
  const host = new AgentHost({
    store,
    drivers: [driver],
    now: () => NOW,
    config: {
      profiles: ["~/.claude-a", "~/.claude-b"],
      defaultProfile: "~/.claude-a",
      defaultMode: "auto",
      defaultSandbox: true,
      idleReleaseMinutes: 0,
      workspaces: {
        "proj-a": { maxWorking: 2, reserveHeadroom: 0.25 },
      },
    },
    resolveRepo: (dir) => ({ repoRoot: dir, externalGitDir: null }),
  });
  await host.start();
  await trustDirectory(host, cwd);
  const tokens = new TokenStore(dataDir);
  const assets = new PageAssets({ script: "", styles: "" }, "test-fair-1");
  const server = serve({
    host,
    port: 0,
    allowedLogins: [],
    localKey: "d".repeat(64),
    tokens,
    assets,
  });
  const baseUrl = `http://127.0.0.1:${server.port}`;

  try {
    // Both profiles start with equal 50% headroom.
    store.writeLimit({
      profile: "~/.claude-a",
      window: "seven_day",
      status: "allowed",
      utilization: 0.5,
      resetsAt: RESET,
    });
    store.writeLimit({
      profile: "~/.claude-b",
      window: "seven_day",
      status: "allowed",
      utilization: 0.5,
      resetsAt: RESET,
    });

    const tokA = await tokens.create({
      name: "proj-a",
      workspace: "proj-a",
      scopes: ["read", "sessions:write"],
      dirs: [cwd],
    });
    const clientA = new HelmClient({ baseUrl, token: tokA.token });
    const admin = new HelmClient({ baseUrl, localKey: "d".repeat(64) });

    // Pool exposes proj-a policy even before any sessions exist.
    const poolBefore = await clientA.pool();
    assertEquals(poolBefore.workspaces, [{
      workspace: "proj-a",
      working: 0,
      waiting: 0,
      listening: 0,
      idle: 0,
      error: 0,
      total: 0,
      policy: { maxWorking: 2, reserveHeadroom: 0.25 },
    }]);

    // Start two concurrent sessions in proj-a: burst spreads across a and b!
    const s1 = await clientA.startSession({
      cwd,
      title: "Burst 1",
      prompt: "task 1",
    });
    const s2 = await clientA.startSession({
      cwd,
      title: "Burst 2",
      prompt: "task 2",
    });
    const r1 = await clientA.getSession(s1.sessionId!);
    const r2 = await clientA.getSession(s2.sessionId!);
    assertEquals(
      [r1.profile, r2.profile].sort(),
      ["~/.claude-a", "~/.claude-b"],
      "concurrent starts should spread across profiles instead of piling onto one",
    );

    // Third concurrent start in proj-a hits maxWorking=2 -> HTTP 409 workspace-busy.
    const busyErr = await assertRejects(
      () =>
        clientA.startSession({
          cwd,
          title: "Burst 3",
          prompt: "task 3",
        }),
      HelmApiError,
    );
    assertEquals(busyErr.status, 409);
    assertEquals(busyErr.code, "workspace-busy");

    // Interactive "default" workspace is unaffected by proj-a's maxWorking cap.
    const defStart = await admin.startSession({
      cwd,
      title: "Interactive default",
      prompt: "still runs",
    });
    assertEquals(defStart.status, "succeeded");

    // Archive proj-a's two sessions so maxWorking is free, then drop both
    // accounts to 15% headroom (85% used), below proj-a's 25% reserveHeadroom.
    await clientA.archive(s1.sessionId!, true);
    await clientA.archive(s2.sessionId!, true);
    store.writeLimit({
      profile: "~/.claude-a",
      window: "seven_day",
      status: "allowed",
      utilization: 0.85,
      resetsAt: RESET,
    });
    store.writeLimit({
      profile: "~/.claude-b",
      window: "seven_day",
      status: "allowed",
      utilization: 0.85,
      resetsAt: RESET,
    });

    const headroomErr = await assertRejects(
      () =>
        clientA.startSession({
          cwd,
          title: "Blocked by headroom",
          prompt: "should wait",
        }),
      HelmApiError,
    );
    assertEquals(headroomErr.status, 409);
    assertEquals(headroomErr.code, "workspace-headroom");

    // Interactive "default" workspace STILL runs with the reserved 15% headroom!
    const def2 = await admin.startSession({
      cwd,
      title: "Interactive still ok",
      prompt: "reserved for me",
    });
    assertEquals(def2.status, "succeeded");
  } finally {
    await server.stop();
    await host.stop();
    store.close();
    Deno.removeSync(dataDir, { recursive: true });
  }
});
