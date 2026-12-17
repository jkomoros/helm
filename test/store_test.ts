import { DatabaseSync } from "node:sqlite";
import { assertEquals, assertThrows } from "@std/assert";
import { Store } from "../src/host/store.ts";
import type { NewEvent } from "../src/host/store.ts";

function newStore(): Store {
  const store = new Store(":memory:");
  for (const id of ["a", "b"]) {
    store.createSession({
      id,
      provider: "claude",
      title: id,
      cwd: `/tmp/${id}`,
      repoRoot: `/tmp/${id}`,
      profile: "~/.claude",
      mode: "auto",
      sandbox: true,
      sandboxWritePaths: [],
    });
  }
  return store;
}

function event(kind: string, text: string | null = null): NewEvent {
  return {
    source: "provider",
    kind,
    role: "assistant",
    text,
    toolName: null,
    toolUseId: null,
    parentToolUseId: null,
    native: { kind, text },
  };
}

Deno.test("each session's log counts from 1 without gaps", () => {
  const store = newStore();
  const seqs = [
    store.appendEvent("a", event("assistant")).seq,
    store.appendEvent("b", event("assistant")).seq,
    store.appendEvent("a", event("assistant")).seq,
    store.appendEvent("a", event("assistant")).seq,
    store.appendEvent("b", event("assistant")).seq,
  ];
  assertEquals(seqs, [1, 1, 2, 3, 2]);
  assertEquals(store.session("a")!.lastSeq, 3);
  assertEquals(store.session("b")!.lastSeq, 2);
  store.close();
});

Deno.test("appending to an unknown session writes nothing", () => {
  const store = newStore();
  assertThrows(() => store.appendEvent("nope", event("assistant")));
  assertEquals(store.eventsAfter("nope", 0), []);
  store.close();
});

Deno.test("catch-up returns exactly what follows the given seq", () => {
  const store = newStore();
  for (let i = 1; i <= 6; i++) store.appendEvent("a", event("user", `${i}`));
  assertEquals(store.eventsAfter("a", 0).map((e) => e.seq), [1, 2, 3, 4, 5, 6]);
  assertEquals(store.eventsAfter("a", 4).map((e) => e.seq), [5, 6]);
  assertEquals(store.eventsAfter("a", 6), []);
  assertEquals(store.eventsAfter("a", 4)[0].native, {
    kind: "user",
    text: "5",
  });
  store.close();
});

Deno.test("catch-up leaves out deltas a complete message replaced", () => {
  const store = newStore();
  store.appendEvent("a", event("user")); // 1
  store.appendEvent("a", event("delta")); // 2
  store.appendEvent("a", event("delta")); // 3
  store.appendEvent("a", event("assistant")); // 4
  store.appendEvent("a", event("delta")); // 5: still being written
  assertEquals(store.eventsAfter("a", 0).map((e) => e.seq), [1, 4, 5]);
  // A client that already holds the stale deltas asks from where it is and
  // gets the message that replaces them.
  assertEquals(store.eventsAfter("a", 3).map((e) => e.seq), [4, 5]);
  // A cold open gets a page of whole messages plus every live delta.
  assertEquals(store.eventsTail("a", 1).events.map((e) => e.seq), [4, 5]);
  store.appendEvent("a", event("result")); // 6
  assertEquals(store.eventsAfter("a", 0).map((e) => e.seq), [1, 4, 6]);
  assertEquals(store.eventsAfter("a", 0, 2).map((e) => e.seq), [1, 4]);
  store.close();
});

Deno.test("a sub-agent's message leaves the main thread's streaming deltas", () => {
  const store = newStore();
  const child = (kind: string): NewEvent => ({
    ...event(kind),
    parentToolUseId: "t1",
  });
  store.appendEvent("a", event("user")); // 1
  store.appendEvent("a", event("delta")); // 2: the main thread's block starts
  store.appendEvent("a", event("delta")); // 3
  store.appendEvent("a", child("delta")); // 4
  store.appendEvent("a", child("assistant")); // 5: a sub-agent's message
  store.appendEvent("a", event("delta")); // 6
  // The main thread's block keeps its start; the sub-agent's deltas go.
  assertEquals(store.eventsTail("a", 1).events.map((e) => e.seq), [
    2,
    3,
    5,
    6,
  ]);
  assertEquals(store.eventsAfter("a", 0).map((e) => e.seq), [1, 2, 3, 5, 6]);
  store.appendEvent("a", event("assistant")); // 7
  assertEquals(store.eventsAfter("a", 0).map((e) => e.seq), [1, 5, 7]);
  store.close();
});

Deno.test("tail and older pages walk the log backwards", () => {
  const store = newStore();
  for (let i = 1; i <= 10; i++) store.appendEvent("a", event("user"));
  const tail = store.eventsTail("a", 4);
  assertEquals(tail.events.map((e) => e.seq), [7, 8, 9, 10]);
  assertEquals(tail.hasMoreBefore, true);
  const older = store.eventsBefore("a", 7, 4);
  assertEquals(older.events.map((e) => e.seq), [3, 4, 5, 6]);
  assertEquals(older.hasMoreBefore, true);
  const oldest = store.eventsBefore("a", 3, 4);
  assertEquals(oldest.events.map((e) => e.seq), [1, 2]);
  assertEquals(oldest.hasMoreBefore, false);
  store.close();
});

Deno.test("a held act is resolved at most once", () => {
  const store = newStore();
  store.createHeldAct({
    id: "h1",
    sessionId: "a",
    toolName: "Bash",
    input: { command: "ls" },
    digest: "d",
    toolUseId: "t1",
    agentId: null,
    reason: null,
  });
  assertEquals(store.session("a")!.heldCount, 1);
  assertEquals(
    store.resolveHeldAct("h1", "allowed", "me", null)?.status,
    "allowed",
  );
  assertEquals(store.resolveHeldAct("h1", "denied", "me", null), undefined);
  assertEquals(store.heldAct("h1")!.status, "allowed");
  assertEquals(store.session("a")!.heldCount, 0);
  store.close();
});

Deno.test("in-flight receipts become unknown on recovery", () => {
  const store = newStore();
  store.writeReceipt({ commandId: "c1", sessionId: "a", status: "in-flight" });
  store.writeReceipt({ commandId: "c2", sessionId: "a", status: "succeeded" });
  assertEquals(store.recoverInFlightReceipts().map((r) => r.commandId), ["c1"]);
  assertEquals(store.receipt("c1")!.status, "unknown");
  assertEquals(store.receipt("c2")!.status, "succeeded");
  store.close();
});

Deno.test("a file from before models were kept gains them from its log", () => {
  const dir = Deno.makeTempDirSync({ prefix: "helm-test-" });
  const path = `${dir}/helm.db`;
  try {
    const before = new Store(path);
    for (const id of ["ran", "never-ran"]) {
      before.createSession({
        id,
        provider: "claude",
        title: id,
        cwd: "/tmp",
        repoRoot: "/tmp",
        profile: "~/.claude",
        mode: "auto",
        sandbox: true,
        sandboxWritePaths: [],
      });
    }
    for (const model of ["first", "last"]) {
      before.appendEvent("ran", { ...event("system.init"), native: { model } });
    }
    before.close();
    const db = new DatabaseSync(path);
    db.exec("ALTER TABLE sessions DROP COLUMN model");
    db.close();

    // Opened twice: the second finds nothing left to do.
    new Store(path).close();
    const after = new Store(path);
    assertEquals(after.session("ran")?.model, "last");
    assertEquals(after.session("never-ran")?.model, null);
    after.close();
  } finally {
    Deno.removeSync(dir, { recursive: true });
  }
});

Deno.test("a database from before roles opens, and can be copied", async () => {
  const dir = Deno.makeTempDirSync({ prefix: "helm-test-" });
  try {
    const path = `${dir}/helm.db`;
    const old = new DatabaseSync(path);
    old.exec(`CREATE TABLE sessions (
      id TEXT PRIMARY KEY, provider TEXT NOT NULL, title TEXT NOT NULL,
      cwd TEXT NOT NULL, repo_root TEXT NOT NULL, profile TEXT NOT NULL,
      mode TEXT NOT NULL, sandbox INTEGER NOT NULL, status TEXT NOT NULL,
      status_detail TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      archived INTEGER NOT NULL DEFAULT 0, last_seq INTEGER NOT NULL DEFAULT 0,
      provider_started INTEGER NOT NULL DEFAULT 0,
      sandbox_write_paths TEXT NOT NULL DEFAULT '[]');
      INSERT INTO sessions (id, provider, title, cwd, repo_root, profile, mode,
        sandbox, status, created_at, updated_at)
      VALUES ('s', 'claude', 't', '/w', '/w', '~/.claude', 'auto', 0, 'idle',
        '2026', '2026');`);
    old.close();
    const store = new Store(path);
    assertEquals(store.session("s")?.role, null);
    // Nor a group chosen for them.
    assertEquals(store.session("s")?.groupRoot, null);
    // Claude sessions from before Codex have no provider id of their own.
    assertEquals(store.sessionResumeState("s")?.providerSessionId, null);
    await store.copyTo(`${dir}/copy.db`);
    store.close();
    const copy = new Store(`${dir}/copy.db`);
    assertEquals(copy.listSessions().map((s) => s.id), ["s"]);
    copy.close();
  } finally {
    Deno.removeSync(dir, { recursive: true });
  }
});

Deno.test("a Codex thread id is kept beside helm's id, and survives a reopen", () => {
  const dir = Deno.makeTempDirSync({ prefix: "helm-test-" });
  try {
    const path = `${dir}/helm.db`;
    const store = new Store(path);
    store.createSession({
      id: "helm-id",
      provider: "codex",
      title: "t",
      cwd: "/w",
      repoRoot: "/w",
      profile: "~/.codex",
      mode: "auto",
      sandbox: false,
      sandboxWritePaths: [],
    });
    store.updateSession("helm-id", { providerSessionId: "thread-1" });
    store.close();
    const reopened = new Store(path);
    assertEquals(reopened.session("helm-id")?.provider, "codex");
    assertEquals(
      reopened.sessionResumeState("helm-id")?.providerSessionId,
      "thread-1",
    );
    // Trust is per provider: Codex has worked in /w, Claude has not.
    assertEquals(reopened.repoKnown("/w", "codex"), true);
    assertEquals(reopened.repoKnown("/w", "claude"), false);
    reopened.close();
  } finally {
    Deno.removeSync(dir, { recursive: true });
  }
});

Deno.test("a provider is trusted where a session of its ran before moving away", () => {
  const store = new Store(":memory:");
  store.createSession({
    id: "s",
    provider: "claude",
    title: "t",
    cwd: "/a",
    repoRoot: "/a",
    profile: "~/.claude",
    mode: "auto",
    sandbox: false,
    sandboxWritePaths: [],
  });
  const place = (provider: string, repoRoot?: string) => ({
    provider,
    profile: "p",
    account: null,
    mode: "auto",
    model: null,
    providerSessionId: null,
    ...(repoRoot ? { cwd: repoRoot, repoRoot } : {}),
  });
  // A move to Codex recorded before moves named directories, in /a.
  store.appendEvent("s", {
    ...event("helm.moved"),
    native: { from: place("claude"), to: place("codex") },
  });
  store.updateSession("s", { provider: "codex" });
  assertEquals(store.repoKnown("/a", "claude"), true);
  // Then a move to /b, which names where it left.
  store.appendEvent("s", {
    ...event("helm.moved"),
    native: { from: place("codex", "/a"), to: place("codex", "/b") },
  });
  store.updateSession("s", { cwd: "/b", repoRoot: "/b" });
  assertEquals(store.repoKnown("/a", "claude"), true);
  assertEquals(store.repoKnown("/a", "codex"), true);
  assertEquals(store.repoKnown("/b", "codex"), true);
  // Claude never ran in /b.
  assertEquals(store.repoKnown("/b", "claude"), false);
  store.close();
});

Deno.test("lookups by kind use events_by_kind, on a new file and an old one", () => {
  // Read through the primary key, one kind walked a session's whole log:
  // 60 ms a lookup on a long one (docs/perf.md).
  const dir = Deno.makeTempDirSync();
  const path = `${dir}/helm.db`;
  const byKind = (store: Store) =>
    store.queryPlan(
      `SELECT * FROM events WHERE session_id = ? AND kind = ?
       ORDER BY seq DESC LIMIT 1`,
      "s",
      "k",
    ).join(" ");
  const fresh = new Store(path);
  assertEquals(byKind(fresh).includes("events_by_kind"), true);
  fresh.close();
  // A file that lost its statistics, as one restored by a copy might.
  const raw = new DatabaseSync(path);
  raw.exec("DELETE FROM sqlite_stat1");
  raw.close();
  const reopened = new Store(path);
  assertEquals(byKind(reopened).includes("events_by_kind"), true);
  reopened.close();
  Deno.removeSync(dir, { recursive: true });
});
