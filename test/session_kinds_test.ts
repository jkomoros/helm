// Every session has a kind: code, notes or a question (`kinds.ts`). A
// question session is a conversation: it is not archived for answering.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { KIND_KIND, kindEvent, standsDown } from "../src/host/kinds.ts";
import type { SessionRecord } from "../src/host/types.ts";
import {
  answerUnread,
  archiveAsk,
  QUESTION_SETTLE_MS,
  QUESTION_SETTLED_REASON,
} from "../src/client/session-model.ts";
import { intentionBucket } from "../src/client/intentions.ts";
import { cwd, rig, settle } from "./bus-rig.ts";

type Rig = Awaited<ReturnType<typeof rig>>;

const record = (r: Rig, id: string) =>
  r.host.listSessions().find((s) => s.id === id)!;
const kindEvents = (r: Rig, id: string) =>
  r.host.eventsAfter(id, 0).filter((e) => e.kind === KIND_KIND);

Deno.test("a session is code until its agent says it is a question, once", async () => {
  const r = await rig();
  const id = await r.start("what is the status of the release?");
  assertEquals(record(r, id).kind, undefined);
  const call = await r.driver.tool(id, "set_kind", { kind: "question" });
  assertEquals(call.isError, false, call.text);
  // Told how a question session works, there and then.
  assertStringIncludes(call.text, "This is a question session");
  assertEquals(record(r, id).kind, "question");
  const [event] = kindEvents(r, id);
  assertEquals(event.native, {
    type: "agent",
    kind: "question",
    issuedBy: `session:${id}`,
  });
  // Once.
  const again = await r.driver.tool(id, "set_kind", { kind: "code" });
  assertEquals(again.isError, true);
  assertStringIncludes(again.text, "set once");
  const bad = await r.driver.tool(id, "set_kind", { kind: "essay" });
  assertEquals(bad.isError, true);
  await r.host.stop();
});

Deno.test("the user's kind wins over the agent's, and only early may the agent set it", async () => {
  const r = await rig();
  const id = await r.start();
  const set = await r.execute({
    kind: "set-session-kind",
    sessionId: id,
    sessionKind: "question",
  });
  assertEquals(set.status, "succeeded", JSON.stringify(set));
  assertEquals(record(r, id).kind, "question");
  const call = await r.driver.tool(id, "set_kind", { kind: "code" });
  assertEquals(call.isError, true);
  assertStringIncludes(call.text, "the user chose");
  // Back to code by the user: the row says nothing of a kind.
  await r.execute({
    kind: "set-session-kind",
    sessionId: id,
    sessionKind: "code",
  });
  assertEquals(record(r, id).kind, undefined);
  // An agent's own command is refused.
  const byAgent = await r.host.execute({
    id: "agent-kind",
    issuedBy: `session:${id}`,
    kind: "set-session-kind",
    sessionId: id,
    sessionKind: "notes",
  });
  assertEquals(byAgent.error?.code, "not-human");

  const late = await r.start();
  for (let turn = 0; turn < 3; turn++) r.finish(late, `turn ${turn}`);
  await settle();
  const tooLate = await r.driver.tool(late, "set_kind", { kind: "question" });
  assertEquals(tooLate.isError, true);
  assertStringIncludes(tooLate.text, "early");
  await r.host.stop();
});

Deno.test("a question session asks to be archived only once the user stands it down", async () => {
  const r = await rig();
  const id = await r.start("explain what the other team is doing");
  await r.driver.tool(id, "set_kind", { kind: "question" });
  r.finish(id, "Here is where it stands.");
  await settle();
  const early = await r.driver.tool(id, "request_archive", {
    reason: "answered",
  });
  assertEquals(early.isError, true);
  assertStringIncludes(early.text, "question session");
  assertEquals(record(r, id).archiveRequest, null);
  // A follow-up question is not a stand-down.
  await r.execute({ kind: "prompt", sessionId: id, text: "and the PRs?" });
  await settle();
  r.finish(id, "Two are open.");
  assertEquals(
    (await r.driver.tool(id, "request_archive", { reason: "x" })).isError,
    true,
  );
  await r.execute({ kind: "prompt", sessionId: id, text: "great, thanks!" });
  await settle();
  const asked = await r.driver.tool(id, "request_archive", {
    reason: "the user has the answer",
  });
  assertEquals(asked.isError, false, asked.text);
  assertEquals(record(r, id).archiveRequest?.to, "user");
  await r.host.stop();
});

Deno.test("becoming a question withdraws an offer to archive already made", async () => {
  const r = await rig();
  const id = await r.start("what is going on with the deploy?");
  await r.driver.tool(id, "request_archive", { reason: "answered" });
  assertEquals(record(r, id).archiveRequest?.to, "user");
  await r.execute({
    kind: "set-session-kind",
    sessionId: id,
    sessionKind: "question",
  });
  assertEquals(record(r, id).archiveRequest, null);
  await r.host.stop();
});

Deno.test("a question session's start carries its instructions; a code session is told it may become one", async () => {
  const r = await rig();
  const id = await r.start();
  const started = r.driver.calls.find((call) =>
    call.method === "startSession"
  )!;
  const first = (started.input as { instructions?: string }).instructions!;
  assertStringIncludes(first, 'set_kind("question")');
  assert(!first.includes("# This is a question session"));
  await r.execute({
    kind: "set-session-kind",
    sessionId: id,
    sessionKind: "question",
  });
  r.finish(id, "an answer");
  await settle();
  await r.execute({ kind: "prompt", sessionId: id, text: "more" });
  await settle();
  const resumed = r.driver.calls.filter((call) => call.method === "prompt")
    .at(-1)!;
  const again = (resumed.options as { resume: { instructions?: string } })
    .resume.instructions!;
  assertStringIncludes(again, "# This is a question session");
  await r.host.stop();
});

Deno.test("a question's answer, by its words, lists under Answers, not Needs you", async () => {
  const r = await rig();
  const id = await r.start();
  await r.driver.tool(id, "set_kind", { kind: "question" });
  r.finish(id, "It is blocked on review. Want me to look at the PRs too?");
  await settle();
  const row = record(r, id);
  assertEquals(row.asks, false);
  assertEquals(row.unread, true);
  assert(answerUnread(row));
  await r.host.stop();
});

Deno.test("stand-down words", () => {
  for (const said of ["Thanks!", "that’s all", "ok stop", "Thank you, done"]) {
    assert(standsDown(said), said);
  }
  for (const said of ["and the PRs?", "what about Bob's branch", "more"]) {
    assert(!standsDown(said), said);
  }
});

Deno.test("a read question session is offered for archive a day after", () => {
  const now = Date.parse("2026-12-17T12:00:00Z");
  const base = {
    kind: "question",
    archived: false,
    archiveRequest: null,
    status: "idle",
    unread: false,
    asks: false,
    parentId: null,
    updatedAt: new Date(now - QUESTION_SETTLE_MS - 1).toISOString(),
    phase: undefined,
    wait: undefined,
  } as unknown as SessionRecord;
  assertEquals(archiveAsk(base, now), QUESTION_SETTLED_REASON);
  assertEquals(intentionBucket(base, false, now), "done");
  // Not while the answer is unread, nor within the day, nor for code.
  assertEquals(archiveAsk({ ...base, unread: true }, now), null);
  assertEquals(
    archiveAsk({ ...base, updatedAt: new Date(now).toISOString() }, now),
    null,
  );
  assertEquals(archiveAsk({ ...base, kind: undefined }, now), null);
  // A child's is its parent's to archive.
  assertEquals(archiveAsk({ ...base, parentId: "p" }, now), null);
});

Deno.test("a sub-agent cannot make itself a question session: its final message is a report to its parent", async () => {
  const r = await rig({ providers: ["codex"] });
  r.other("codex").source.capabilities.sessionTools = true;
  await r.execute({
    kind: "start",
    trustDirectory: true,
    cwd,
    prompt: "hello",
    provider: "codex",
  });
  const parent = await r.start();
  for (const provider of ["claude", "codex"] as const) {
    const child = await r.spawn(parent, { provider });
    const driver = provider === "claude" ? r.driver : r.other("codex");
    const call = await driver.tool(child, "set_kind", { kind: "question" });
    assertEquals(call.isError, true, `${provider}: ${call.text}`);
    assertStringIncludes(call.text, "report to it");
    assertEquals(record(r, child).kind, undefined);
    assertEquals(kindEvents(r, child), []);
  }
  // A top-level session still may.
  const own = await r.driver.tool(parent, "set_kind", { kind: "question" });
  assertEquals(own.isError, false, own.text);
  await r.host.stop();
});

Deno.test("a question kind a sub-agent set before it was refused does not hold; the user's does", async () => {
  const r = await rig();
  const parent = await r.start();
  const child = await r.spawn(parent);
  r.store.appendEvent(
    child,
    kindEvent({
      type: "agent",
      kind: "question",
      issuedBy: `session:${child}`,
    }),
  );
  // A fresh host over the same log, as after a restart.
  await r.host.stop();
  const again = await rig({ store: r.store });
  assertEquals(record(again, child).kind, undefined);
  // The user may still make it a conversation of theirs.
  const set = await again.execute({
    kind: "set-session-kind",
    sessionId: child,
    sessionKind: "question",
  });
  assertEquals(set.status, "succeeded", JSON.stringify(set));
  assertEquals(record(again, child).kind, "question");
  await again.host.stop();
});

Deno.test("a sub-agent's final message is shown as its report to its parent", async () => {
  const r = await rig();
  const parent = await r.start();
  const child = await r.spawn(parent);
  await settle();
  r.finish(child, "Looks right to me.");
  await settle();
  const latest = r.host.sessionOverview(child)!.latest!;
  assertEquals(latest.text, "Looks right to me.");
  assertEquals(latest.reportedTo?.sessionId, parent);
  assert(latest.reportedTo?.title);
  r.finish(parent, "Done.");
  await settle();
  assertEquals(r.host.sessionOverview(parent)!.latest?.reportedTo, undefined);
  await r.host.stop();
});
