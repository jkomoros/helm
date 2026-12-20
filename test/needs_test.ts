import { assert, assertEquals } from "@std/assert";
import { needsFor } from "../src/host/needs.ts";
import type { HeldAct, SessionRecord } from "../src/host/types.ts";
import { rig, settle } from "./bus-rig.ts";
import { claudeEvents } from "./fake-driver.ts";

function record(over: Partial<SessionRecord>): SessionRecord {
  return {
    id: "s1",
    provider: "claude",
    title: "Session 1",
    cwd: "/tmp/a",
    repoRoot: "/tmp/a",
    groupRoot: null,
    group: "/tmp/a",
    profile: "~/.claude",
    mode: "auto",
    model: null,
    sandbox: true,
    status: "idle",
    statusDetail: null,
    createdAt: "2026-12-19T10:00:00Z",
    updatedAt: "2026-12-19T10:00:00Z",
    archived: false,
    lastSeq: 1,
    heldCount: 0,
    role: null,
    parentId: null,
    overage: null,
    archiveRequest: null,
    instructions: null,
    makesTemplates: false,
    templateId: null,
    parked: false,
    running: [],
    subagents: [],
    context: null,
    unread: false,
    asks: false,
    workspace: "default",
    ...over,
  };
}

Deno.test("needsFor builds items across kinds, skips quiet/archived, and folds ancestor relays", () => {
  const parent = record({
    id: "p1",
    title: "Parent",
    asks: true,
    question: "Should we proceed?",
    updatedAt: "2026-12-19T10:05:00Z",
  });
  const child = record({
    id: "c1",
    parentId: "p1",
    title: "Child Pitch",
    asks: true,
    awaits: { kind: "pitch", mark: 12 },
    updatedAt: "2026-12-19T10:04:00Z",
  });
  const parked = record({
    id: "p-quiet",
    title: "Parked",
    parked: true,
    asks: true,
    question: "Ignored while parked?",
  });
  const archived = record({
    id: "arch",
    title: "Archived",
    archived: true,
    overage: "held",
  });
  const held: HeldAct[] = [
    {
      id: "h1",
      sessionId: "c1",
      toolName: "Bash",
      input: { command: "rm -rf foo" },
      digest: "abc",
      toolUseId: "tu1",
      agentId: null,
      reason: "Run command",
      status: "pending",
      createdAt: "2026-12-19T10:06:00Z",
      resolvedAt: null,
      resolvedBy: null,
      note: null,
    },
    {
      id: "h-parked",
      sessionId: "p-quiet",
      toolName: "Bash",
      input: {},
      digest: "def",
      toolUseId: null,
      agentId: null,
      reason: null,
      status: "pending",
      createdAt: "2026-12-19T10:07:00Z",
      resolvedAt: null,
      resolvedBy: null,
      note: null,
    },
  ];

  const items = needsFor([parent, child, parked, archived], held);
  // Parked and archived produce nothing; parent's relayed question folds into child's pitch.
  assertEquals(items.map((i) => i.id), ["held:h1", "mark:c1:12"]);
  assertEquals(items[0].kind, "held");
  assertEquals(items[1].kind, "pitch");
  assertEquals(items[1].alsoAskedBy, [{ sessionId: "p1", title: "Parent" }]);
});

Deno.test("host.needs() scopes cleanly by workspace across held acts, approvals, and bus proposals", async () => {
  const { host, driver, store } = await rig();
  try {
    const startIn = async (id: string, title: string, workspace: string) => {
      const receipt = await host.execute({
        id,
        kind: "start",
        issuedBy: "local",
        cwd: Deno.cwd(),
        prompt: `work on ${title}`,
        title,
        trustDirectory: true,
        workspace,
      });
      assertEquals(receipt.status, "succeeded");
      return receipt.sessionId!;
    };

    const a = await startIn("sa", "Alpha", "proj-a");
    const b = await startIn("sb", "Beta", "proj-b");

    // Alpha asks for approval via tool and ends turn.
    const ask = await driver.tool(a, "request_approval", {
      act: "Deploy Alpha v1",
      detail: "All checks green",
    });
    assert(!ask.isError, ask.text);
    driver.emit(a, claudeEvents.assistant("Waiting on deploy approval."));
    driver.emit(a, claudeEvents.result("Waiting on deploy approval."));

    // Beta triggers a permission request (held act).
    const perm = driver.ask(b, "Bash", { command: "echo hi" }, "perm-b");
    await settle();

    const needsA = host.needs({ workspace: "proj-a" });
    const needsB = host.needs({ workspace: "proj-b" });
    const needsAll = host.needs();

    assertEquals(needsA.length, 1);
    assertEquals(needsA[0].workspace, "proj-a");
    assertEquals(needsA[0].kind, "approval");
    assertEquals(needsA[0].title, "Deploy Alpha v1");

    assertEquals(needsB.length, 1);
    assertEquals(needsB[0].workspace, "proj-b");
    assertEquals(needsB[0].kind, "held");
    assertEquals(needsB[0].data?.toolName, "Bash");

    assertEquals(needsAll.length, 2);

    // Resolve Beta's held act cleanly so teardown doesn't hang.
    await host.execute({
      id: "ans-b",
      kind: "answer-held-act",
      issuedBy: "local",
      sessionId: b,
      heldActId: needsB[0].data!.heldActId as string,
      digest: needsB[0].data!.digest as string,
      decision: "deny",
    });
    await perm;
  } finally {
    await host.stop();
    store.close();
  }
});
