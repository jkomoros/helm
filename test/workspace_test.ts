import { assert, assertEquals } from "@std/assert";
import { DatabaseSync } from "node:sqlite";
import { Store } from "../src/host/store.ts";
import { DEFAULT_WORKSPACE } from "../src/host/types.ts";
import { parseClientMessage } from "../src/web/protocol.ts";
import { rig, settle } from "./bus-rig.ts";
import { claudeEvents } from "./fake-driver.ts";

Deno.test("store migrates pre-workspace databases to 'default' without touching events", () => {
  const dir = Deno.makeTempDirSync({ prefix: "helm-ws-mig-" });
  const path = `${dir}/helm.db`;
  try {
    // Open a fresh store, seed a session and event, then strip the workspace
    // column from sessions to simulate an older database.
    const seed = new Store(path);
    seed.createSession({
      id: "old1",
      provider: "claude",
      title: "legacy",
      cwd: "/tmp/a",
      repoRoot: "/tmp/a",
      profile: "~/.claude",
      mode: "auto",
      sandbox: true,
      sandboxWritePaths: [],
    });
    seed.appendEvent("old1", {
      source: "helm",
      kind: "helm.prompt",
      role: "user",
      text: "hello",
      toolName: null,
      toolUseId: null,
      parentToolUseId: null,
      native: { text: "hello" },
    });
    seed.close();

    const raw = new DatabaseSync(path);
    raw.exec("DROP INDEX IF EXISTS sessions_by_workspace");
    raw.exec("ALTER TABLE sessions DROP COLUMN workspace");
    raw.close();

    const migrated = new Store(path);
    assertEquals(migrated.session("old1")?.workspace, DEFAULT_WORKSPACE);
    assertEquals(migrated.listSessions({ workspace: "default" }).length, 1);
    assertEquals(migrated.listSessions({ workspace: "other" }).length, 0);
    // Append-only event log survived untouched.
    assertEquals(migrated.eventsAfter("old1", 0).map((e) => e.text), ["hello"]);
    migrated.close();
  } finally {
    Deno.removeSync(dir, { recursive: true });
  }
});

Deno.test("start command validates workspace names and filters listSessions", async () => {
  const { host, store } = await rig();
  try {
    // Protocol parser accepts workspace on start.
    const parsed = parseClientMessage(
      JSON.stringify({
        type: "command",
        command: {
          id: "p1",
          kind: "start",
          cwd: "/tmp/a",
          prompt: "hi",
          workspace: "proj-a",
        },
      }),
      "local",
    );
    assert(parsed.type === "command" && parsed.command.kind === "start");
    assertEquals(parsed.command.workspace, "proj-a");

    // Invalid workspace name is refused cleanly.
    const bad = await host.execute({
      id: "bad-ws",
      kind: "start",
      issuedBy: "local",
      cwd: Deno.cwd(),
      prompt: "hi",
      trustDirectory: true,
      workspace: "Bad Space!",
    });
    assertEquals(bad.status, "failed");
    assertEquals(bad.error?.code, "bad-workspace");

    // Valid workspaces isolate listSessions({ workspace }).
    const def = await host.execute({
      id: "s-def",
      kind: "start",
      issuedBy: "local",
      cwd: Deno.cwd(),
      prompt: "in default",
      trustDirectory: true,
    });
    const a = await host.execute({
      id: "s-a",
      kind: "start",
      issuedBy: "local",
      cwd: Deno.cwd(),
      prompt: "in proj-a",
      trustDirectory: true,
      workspace: "proj-a",
    });
    const b = await host.execute({
      id: "s-b",
      kind: "start",
      issuedBy: "local",
      cwd: Deno.cwd(),
      prompt: "in proj-b",
      trustDirectory: true,
      workspace: "proj-b",
    });
    assertEquals(def.status, "succeeded");
    assertEquals(a.status, "succeeded");
    assertEquals(b.status, "succeeded");

    assertEquals(
      host.listSessions({ workspace: "default" }).map((s) => s.id),
      [def.sessionId!],
    );
    assertEquals(
      host.listSessions({ workspace: "proj-a" }).map((s) => s.id),
      [a.sessionId!],
    );
    assertEquals(
      host.listSessions({ workspace: "proj-b" }).map((s) => s.id),
      [b.sessionId!],
    );
    assertEquals(host.listSessions().length, 3);
  } finally {
    await host.stop();
    store.close();
  }
});

Deno.test("bus children inherit workspace, and bus + waits isolate across workspaces", async () => {
  const { host, driver, store } = await rig();
  const tool = (id: string, name: string, args: Record<string, unknown>) =>
    driver.tool(id, name, args);
  try {
    const startIn = async (id: string, title: string, workspace?: string) => {
      const receipt = await host.execute({
        id,
        kind: "start",
        issuedBy: "local",
        cwd: Deno.cwd(),
        prompt: `work on ${title}`,
        title,
        trustDirectory: true,
        ...(workspace ? { workspace } : {}),
      });
      assertEquals(receipt.status, "succeeded");
      driver.emit(receipt.sessionId!, claudeEvents.result("ready"));
      await settle();
      return receipt.sessionId!;
    };

    const a1 = await startIn("a1", "Alpha One", "proj-a");
    const a2 = await startIn("a2", "Alpha Two", "proj-a");
    const b1 = await startIn("b1", "Beta One", "proj-b");
    const bArch = await startIn("b-arch", "Beta Archived", "proj-b");
    await host.execute({
      id: "arch-b",
      kind: "archive",
      issuedBy: "local",
      sessionId: bArch,
      archived: true,
    });

    // 1. Child spawned by a1 inherits workspace "proj-a".
    const spawnRes = await tool(a1, "spawn_session", {
      name: "Alpha Child",
      prompt: "subtask",
    });
    assert(!spawnRes.isError, spawnRes.text);
    const child = host.listSessions({ workspace: "proj-a" }).find((s) =>
      s.parentId === a1
    );
    assert(child, "child should be listed in proj-a");
    assertEquals(child.workspace, "proj-a");

    // 2. list_sessions(scope: "all") in proj-a sees a2, never b1.
    const listed = await tool(a1, "list_sessions", { scope: "all" });
    assert(!listed.isError);
    assert(listed.text.includes("Alpha Two"));
    assert(!listed.text.includes("Beta One"));
    assert(!listed.text.includes(b1));

    // 3. find_archived_sessions in proj-a never sees proj-b's archived session.
    const archived = await tool(a1, "find_archived_sessions", {});
    assert(!archived.isError);
    assert(!archived.text.includes("Beta Archived"));
    assert(!archived.text.includes(bArch));

    // 4. send_message, read_session, revive_session, propose_handoff across
    //    workspaces are refused as nonexistent.
    const sendCross = await tool(a1, "send_message", {
      to: b1,
      text: "hello across workspace",
    });
    assert(sendCross.isError);
    assert(sendCross.text.includes("no session"));

    const readCross = await tool(a1, "read_session", { sessionId: b1 });
    assert(readCross.isError);
    assert(readCross.text.includes("no session"));

    const reviveCross = await tool(a1, "revive_session", {
      sessionId: bArch,
      reason: "trying to cross",
    });
    assert(reviveCross.isError);

    const handoffCross = await tool(a1, "propose_handoff", {
      to: b1,
      reason: "cross workspace",
    });
    assert(handoffCross.isError);
    assert(handoffCross.text.includes("no session"));

    // 5. park_until(session) cannot watch a session in another workspace.
    const parkCross = await tool(a1, "park_until", {
      summary: "wait on beta",
      conditions: [{ kind: "session", sessionId: b1, on: "turn-ends" }],
    });
    assert(parkCross.isError);
    assert(parkCross.text.includes("no session"));

    // 6. Within proj-a, peer messaging works normally.
    const sendSame = await tool(a1, "send_message", {
      to: a2,
      text: "hello peer",
    });
    assert(!sendSame.isError, sendSame.text);
  } finally {
    await host.stop();
    store.close();
  }
});
