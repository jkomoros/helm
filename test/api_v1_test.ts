import { assert, assertEquals, assertRejects } from "@std/assert";
import {
  type ApiV1ServerMessage,
  HelmApiError,
  HelmClient,
} from "../src/api/client.ts";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import { PageAssets } from "../src/web/assets.ts";
import { serve } from "../src/web/server.ts";
import { TokenStore } from "../src/web/tokens.ts";
import { claudeEvents, FakeDriver } from "./fake-driver.ts";

const cwd = Deno.makeTempDirSync({ prefix: "helm-api-v1-" });
globalThis.addEventListener("unload", () => Deno.removeSync(cwd));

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

async function rig(options: {
  localKey?: string;
  allowedOrigins?: string[];
} = {}) {
  const dataDir = Deno.makeTempDirSync({ prefix: "helm-api-data-" });
  const store = new Store(":memory:");
  const driver = new FakeDriver();
  const host = new AgentHost({
    store,
    drivers: [driver],
    config: {
      profiles: ["~/.claude", "~/.claude-second"],
      defaultProfile: "~/.claude",
      defaultMode: "auto",
      defaultSandbox: true,
      idleReleaseMinutes: 0,
    },
    resolveRepo: (dir) => ({ repoRoot: dir, externalGitDir: null }),
  });
  await host.start();
  await trustDirectory(host, cwd);
  const tokens = new TokenStore(dataDir);
  const assets = new PageAssets({
    script: "/* script */",
    styles: "/* styles */",
  }, "test-api-1");
  const server = serve({
    host,
    port: 0,
    allowedLogins: ["alice@example.com"],
    localKey: options.localKey,
    tokens,
    allowedOrigins: options.allowedOrigins,
    assets,
  });
  const baseUrl = `http://127.0.0.1:${server.port}`;
  return {
    host,
    driver,
    tokens,
    baseUrl,
    async stop() {
      await server.stop();
      await host.stop();
      store.close();
      Deno.removeSync(dataDir, { recursive: true });
    },
  };
}

Deno.test("/api/v1 enforces auth, scopes, CORS allowedOrigins, and workspace isolation", async () => {
  const r = await rig({
    localKey: "a".repeat(64),
    allowedOrigins: ["http://127.0.0.1:5173"],
  });
  try {
    const readOnly = await r.tokens.create({
      name: "proj-a reader",
      workspace: "proj-a",
      scopes: ["read"],
    });
    const writerA = await r.tokens.create({
      name: "proj-a writer",
      workspace: "proj-a",
      scopes: ["read", "sessions:write"],
      dirs: [cwd],
    });
    const writerB = await r.tokens.create({
      name: "proj-b writer",
      workspace: "proj-b",
      scopes: ["read", "sessions:write", "needs:resolve"],
      dirs: [cwd],
    });

    // Unauthenticated local request refused when localKey is set.
    const unauth = await fetch(`${r.baseUrl}/api/v1/info`);
    assertEquals(unauth.status, 401);
    await unauth.body?.cancel();

    // Unknown Origin refused with 403.
    const badOrigin = await fetch(`${r.baseUrl}/api/v1/info`, {
      headers: {
        origin: "http://127.0.0.1:9999",
        authorization: `Bearer ${readOnly.token}`,
      },
    });
    assertEquals(badOrigin.status, 403);
    await badOrigin.body?.cancel();

    // Allowed loopback Origin succeeds on preflight OPTIONS and GET with token.
    const preflight = await fetch(`${r.baseUrl}/api/v1/info`, {
      method: "OPTIONS",
      headers: { origin: "http://127.0.0.1:5173" },
    });
    assertEquals(preflight.status, 204);
    assertEquals(
      preflight.headers.get("access-control-allow-origin"),
      "http://127.0.0.1:5173",
    );
    await preflight.body?.cancel();

    const corsGet = await fetch(`${r.baseUrl}/api/v1/info`, {
      headers: {
        origin: "http://127.0.0.1:5173",
        authorization: `Bearer ${readOnly.token}`,
      },
    });
    assertEquals(corsGet.status, 200);
    assertEquals(
      corsGet.headers.get("access-control-allow-origin"),
      "http://127.0.0.1:5173",
    );
    const infoBody = await corsGet.json();
    assertEquals(infoBody.workspace, "proj-a");

    // Cross-origin without Bearer token is refused even with X-Helm-Key.
    const crossNoToken = await fetch(`${r.baseUrl}/api/v1/info`, {
      headers: {
        origin: "http://127.0.0.1:5173",
        "x-helm-key": "a".repeat(64),
      },
    });
    assertEquals(crossNoToken.status, 401);
    await crossNoToken.body?.cancel();

    // Read-only token cannot start a session.
    const roClient = new HelmClient({
      baseUrl: r.baseUrl,
      token: readOnly.token,
    });
    const roErr = await assertRejects(
      () => roClient.startSession({ cwd, prompt: "hi" }),
      HelmApiError,
    );
    assertEquals(roErr.status, 403);
    assertEquals(roErr.code, "insufficient-scope");

    // Non-admin workspace token cannot request bypassPermissions.
    const clientA = new HelmClient({
      baseUrl: r.baseUrl,
      token: writerA.token,
    });
    const bpErr = await assertRejects(
      () =>
        clientA.startSession({
          cwd,
          prompt: "hi",
          mode: "bypassPermissions",
        }),
      HelmApiError,
    );
    assertEquals(bpErr.status, 403);
    assertEquals(bpErr.code, "mode-forbidden");

    // Start one session in proj-a and one in proj-b.
    const clientB = new HelmClient({
      baseUrl: r.baseUrl,
      token: writerB.token,
    });
    const rA = await clientA.startSession({
      cwd,
      title: "Secret A",
      prompt: "work on A",
    });
    assertEquals(rA.status, "succeeded");
    const idA = rA.sessionId!;
    const rB = await clientB.startSession({
      cwd,
      title: "Secret B",
      prompt: "work on B",
    });
    assertEquals(rB.status, "succeeded");
    const idB = rB.sessionId!;

    // Each client sees only its own workspace's sessions.
    assertEquals((await clientA.listSessions()).map((s) => s.id), [idA]);
    assertEquals((await clientB.listSessions()).map((s) => s.id), [idB]);

    // Cross-workspace session lookup returns 404 (not enumerable).
    const crossGet = await assertRejects(
      () => clientA.getSession(idB),
      HelmApiError,
    );
    assertEquals(crossGet.status, 404);

    // Cross-workspace query parameter returns 403.
    const crossList = await assertRejects(
      () => clientA.listSessions({ workspace: "proj-b" }),
      HelmApiError,
    );
    assertEquals(crossList.status, 403);

    // Pool endpoint gives cross-workspace aggregate counts without leaking titles.
    const pool = await clientA.pool();
    assertEquals(pool.v, 1);
    assertEquals(
      pool.workspaces.map((w) => [w.workspace, w.total]),
      [["proj-a", 1], ["proj-b", 1]],
    );
    const poolJson = JSON.stringify(pool);
    assert(!poolJson.includes("Secret B"));

    // Admin via localKey sees both workspaces.
    const admin = new HelmClient({
      baseUrl: r.baseUrl,
      localKey: "a".repeat(64),
    });
    assertEquals((await admin.listSessions()).length, 2);
  } finally {
    await r.stop();
  }
});

Deno.test("/api/v1/needs/:id/resolve resolves held acts and enforces needs:resolve scope", async () => {
  const r = await rig({ localKey: "b".repeat(64) });
  try {
    const writerNoResolve = await r.tokens.create({
      name: "writer only",
      workspace: "proj-a",
      scopes: ["read", "sessions:write"],
      dirs: [cwd],
    });
    const resolver = await r.tokens.create({
      name: "resolver",
      workspace: "proj-a",
      scopes: ["read", "sessions:write", "needs:resolve"],
      dirs: [cwd],
    });
    const otherWs = await r.tokens.create({
      name: "other ws",
      workspace: "proj-b",
      scopes: ["read", "needs:resolve"],
    });

    const client = new HelmClient({
      baseUrl: r.baseUrl,
      token: resolver.token,
    });
    const started = await client.startSession({
      cwd,
      title: "Needs test",
      prompt: "run bash",
    });
    const sessionId = started.sessionId!;

    // Trigger a held permission act on the fake driver.
    const decisionPromise = r.driver.ask(
      sessionId,
      "Bash",
      { command: "echo hi" },
      "toolu_1",
      { title: "Needs approval" },
    );

    // Wait briefly for the held act to register.
    let needs = await client.needs();
    for (let i = 0; i < 20 && needs.length === 0; i++) {
      await new Promise((res) => setTimeout(res, 10));
      needs = await client.needs();
    }
    assertEquals(needs.length, 1);
    assertEquals(needs[0].kind, "held");
    assertEquals(needs[0].sessionId, sessionId);

    // Other workspace cannot see or resolve this need.
    const clientOther = new HelmClient({
      baseUrl: r.baseUrl,
      token: otherWs.token,
    });
    assertEquals(await clientOther.needs(), []);
    const crossResolve = await assertRejects(
      () => clientOther.resolveNeed(needs[0].id, { action: "allow" }),
      HelmApiError,
    );
    assertEquals(crossResolve.status, 404);

    // Token without needs:resolve gets 403.
    const clientNoResolve = new HelmClient({
      baseUrl: r.baseUrl,
      token: writerNoResolve.token,
    });
    const noScopeErr = await assertRejects(
      () => clientNoResolve.resolveNeed(needs[0].id, { action: "allow" }),
      HelmApiError,
    );
    assertEquals(noScopeErr.status, 403);

    // Resolver token approves the held act.
    const receipt = await client.resolveNeed(needs[0].id, { action: "allow" });
    assertEquals(receipt.status, "succeeded");
    const decision = await decisionPromise;
    assertEquals(decision.outcome, "allow");

    // Need is now cleared.
    assertEquals(await client.needs(), []);
  } finally {
    await r.stop();
  }
});

Deno.test("/api/v1/ws streams workspace-scoped updates and per-session events via HelmClient", async () => {
  const r = await rig({ localKey: "c".repeat(64) });
  try {
    const tokA = await r.tokens.create({
      name: "ws-a",
      workspace: "proj-a",
      scopes: ["read", "sessions:write"],
      dirs: [cwd],
    });
    const tokB = await r.tokens.create({
      name: "ws-b",
      workspace: "proj-b",
      scopes: ["read", "sessions:write"],
      dirs: [cwd],
    });
    const clientA = new HelmClient({ baseUrl: r.baseUrl, token: tokA.token });
    const clientB = new HelmClient({ baseUrl: r.baseUrl, token: tokB.token });

    const messagesA: ApiV1ServerMessage[] = [];
    let wake = () => {};
    const streamA = await clientA.connect({
      channels: ["sessions", "pool"],
      onMessage(msg) {
        messagesA.push(msg);
        wake();
      },
    });
    const waitFor = async (
      pred: (msg: ApiV1ServerMessage) => boolean,
    ): Promise<ApiV1ServerMessage> => {
      for (let i = 0; i < 40; i++) {
        const hit = messagesA.find(pred);
        if (hit) return hit;
        await new Promise<void>((resolve) => {
          wake = resolve;
          setTimeout(resolve, 25);
        });
      }
      throw new Error("Timed out waiting for WS message");
    };

    try {
      const hello = await waitFor((m) => m.type === "hello");
      assertEquals(hello.type, "hello");
      if (hello.type === "hello") {
        assertEquals(hello.workspace, "proj-a");
        assertEquals(hello.sessions, []);
        assert(hello.pool !== undefined);
      }

      // Starting a session in proj-b must NOT emit a `session` frame to proj-a,
      // though `pool` updates with aggregate counts.
      const startedB = await clientB.startSession({
        cwd,
        title: "Private B",
        prompt: "hi B",
      });
      assertEquals(startedB.status, "succeeded");

      // Starting a session in proj-a DOES emit a `session` frame to proj-a.
      const startedA = await clientA.startSession({
        cwd,
        title: "Visible A",
        prompt: "hi A",
      });
      const idA = startedA.sessionId!;
      await waitFor((m) => m.type === "session" && m.session.id === idA);

      assertEquals(
        messagesA.some((m) =>
          m.type === "session" && m.session.id === startedB.sessionId
        ),
        false,
        "proj-a stream must never receive proj-b session rows",
      );

      // Subscribing to proj-b's session returns an error; proj-a's streams events.
      streamA.subscribe(startedB.sessionId!);
      await waitFor((m) => m.type === "error" && m.code === "not-found");

      streamA.subscribe(idA, { afterSeq: 0, stream: ["events", "overview"] });
      await waitFor((m) => m.type === "subscribed" && m.sessionId === idA);
      await waitFor((m) => m.type === "events" && m.sessionId === idA);
      await waitFor((m) => m.type === "overview" && m.sessionId === idA);

      // Emit a live assistant event on proj-a's session and verify push delivery.
      r.driver.emit(idA, claudeEvents.assistant("Live answer from A"));
      await waitFor((m) =>
        m.type === "event" && m.sessionId === idA &&
        m.event.text === "Live answer from A"
      );

      // HTTP events and overview endpoints also work via HelmClient.
      const evs = await clientA.events(idA, { afterSeq: 0 });
      assert(evs.events.some((e) => e.text === "Live answer from A"));
      const ov = await clientA.overview(idA);
      assertEquals(ov.sessionId, idA);
    } finally {
      await streamA.close();
    }
  } finally {
    await r.stop();
  }
});

Deno.test("/api/v1 input from a token is an outside program's; the local key's is the user's", async () => {
  const key = "c".repeat(64);
  const r = await rig({ localKey: key });
  try {
    const minted = await r.tokens.create({
      name: "nightly runner",
      workspace: "proj-a",
      scopes: ["read", "sessions:write", "needs:resolve"],
      dirs: [cwd],
    });
    const viaToken = new HelmClient({
      baseUrl: r.baseUrl,
      token: minted.token,
    });
    const viaKey = new HelmClient({ baseUrl: r.baseUrl, localKey: key });
    const origins = (sessionId: string) =>
      r.host.eventsAfter(sessionId, 0)
        .filter((event) => event.kind === "helm.prompt")
        .map((event) => (event.native as { origin: unknown }).origin);
    const external = {
      kind: "external",
      token: minted.record.id,
      name: "nightly runner",
    };

    // The opening prompt of a session a token starts is the program's.
    const started = await viaToken.startSession({
      cwd,
      title: "Report",
      prompt: "run the report",
    });
    const sessionId = started.sessionId!;
    assertEquals(origins(sessionId), [external]);
    r.driver.emit(sessionId, claudeEvents.assistant("Which week?"));
    r.driver.emit(sessionId, claudeEvents.result("Which week?"));

    // And so is what it sends after; the user's own page stays the user.
    assertEquals(
      (await viaToken.prompt(sessionId, "last week")).status,
      "succeeded",
    );
    assertEquals(
      (await viaKey.prompt(sessionId, "this week")).status,
      "succeeded",
    );
    assertEquals(origins(sessionId), [
      external,
      external,
      { kind: "human", issuedBy: "local" },
    ]);
    const given = r.driver.calls.filter((call) =>
      call.id === sessionId && call.method === "prompt"
    );
    assert(given[0].method === "prompt" && given[1].method === "prompt");
    assert(given[0].input.text.includes('the token "nightly runner"'));
    assertEquals(given[1].input.text, "this week");
  } finally {
    await r.stop();
  }
});

Deno.test("/api/v1/homes lists each repository's home, within the token's workspace", async () => {
  const r = await rig({ localKey: "c".repeat(64) });
  try {
    const reader = await r.tokens.create({
      name: "proj-a reader",
      workspace: "proj-a",
      scopes: ["read"],
    });
    const other = await r.tokens.create({
      name: "proj-b reader",
      workspace: "proj-b",
      scopes: ["read"],
    });
    const started = await r.host.execute({
      id: crypto.randomUUID(),
      issuedBy: "local",
      kind: "start",
      cwd,
      prompt: "lead the project",
      workspace: "proj-a",
    });
    const sessionId = started.sessionId!;
    const opened = await r.driver.tool(sessionId, "open_panel", {
      title: "Plan and open decisions",
      html: "<h1>Plan</h1>",
      home: true,
    });
    assertEquals(opened.isError, false, opened.text);
    const homes = await new HelmClient({
      baseUrl: r.baseUrl,
      token: reader.token,
    }).homes();
    assertEquals(homes.length, 1);
    assertEquals(Deno.realPathSync(homes[0].repo), Deno.realPathSync(cwd));
    assertEquals(homes[0].sessionId, sessionId);
    assertEquals(homes[0].title, "Plan and open decisions");
    assert(opened.text.includes(homes[0].panelId));
    assert(!Number.isNaN(Date.parse(homes[0].updatedAt)));
    assertEquals(
      await new HelmClient({ baseUrl: r.baseUrl, token: other.token }).homes(),
      [],
    );
  } finally {
    await r.stop();
  }
});
