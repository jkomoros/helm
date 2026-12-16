import { assert, assertEquals } from "@std/assert";
import {
  activityOf,
  composeOverview,
  foldOverview,
  OverviewFold,
} from "../src/host/overview.ts";
import { landingOf } from "../src/host/landing.ts";
import { runCommand } from "../src/host/pulls.ts";
import { Store } from "../src/host/store.ts";
import type {
  EventRecord,
  HostNotification,
  StoredSession,
} from "../src/host/types.ts";
import { rig, settle } from "./bus-rig.ts";
import { claudeEvents } from "./fake-driver.ts";
import { git, tempRepo } from "./git-repo.ts";

let seq = 0;
function event(
  kind: string,
  native: unknown,
  extra: Partial<EventRecord> = {},
) {
  return {
    sessionId: "s",
    seq: ++seq,
    ts: "2026-01-01T00:00:00Z",
    source: "helm",
    kind,
    role: "system",
    text: null,
    toolName: null,
    toolUseId: null,
    parentToolUseId: null,
    native,
    ...extra,
  } as EventRecord;
}

const mark = (label: string, text: string, from: number) =>
  event("helm.mark", {
    label,
    op: "mark",
    text,
    source: { from, to: from },
    author: "agent",
    origin: { kind: "human", issuedBy: "alice" },
    supersedes: null,
  });

Deno.test("the fold names what a session is doing from its open call", () => {
  const fold = new OverviewFold();
  fold.apply(
    event(
      "assistant",
      claudeEvents.toolUse("Bash", "t1", {
        command: "deno task test\nmore",
      }),
    ),
  );
  assertEquals(fold.activity(), "running deno task test");
  fold.apply(
    event(
      "assistant",
      claudeEvents.toolUse("Edit", "t2", {
        file_path: "/a/src/host/bus.ts",
      }),
    ),
  );
  assertEquals(fold.activity(), "editing bus.ts");
  fold.apply(event("tool_result", claudeEvents.toolResult("t2", "ok")));
  assertEquals(fold.activity(), "running deno task test");
  // A sub-agent's calls are its own, not the session's.
  fold.apply(
    event("assistant", claudeEvents.toolUse("Read", "t3", {}, "agent-1"), {
      parentToolUseId: "agent-1",
    }),
  );
  assertEquals(fold.activity(), "running deno task test");
  fold.apply(event("result", claudeEvents.result("done")));
  assertEquals(fold.activity(), null);
  assertEquals(
    activityOf("mcp__helm__wait_for_session", {}),
    "waiting for a sub-agent",
  );
});

Deno.test("marks are versioned per label, with the version before", () => {
  const one = event("result", claudeEvents.result("one"));
  const pitch1 = mark("pitch", "first pitch", one.seq);
  const typed = event("helm.prompt", {
    text: "hm",
    origin: { kind: "human", issuedBy: "alice" },
  });
  const two = event("result", claudeEvents.result("two"));
  const events = [
    one,
    pitch1,
    typed,
    two,
    mark("pitch", "second pitch", two.seq),
    mark("plan", "the plan", two.seq),
    // helm's own prompt is not a turn the user took.
    event("helm.prompt", { text: "x", origin: { kind: "system" } }),
    event("result", claudeEvents.result("three")),
  ];
  const fold = foldOverview(events);
  const [plan, pitch] = fold.view();
  assertEquals(pitch.label, "pitch");
  assertEquals(pitch.version, 2);
  assertEquals(pitch.text, "second pitch");
  assertEquals(pitch.previous, { version: 1, text: "first pitch" });
  assertEquals(pitch.turnsAgo, 1);
  assertEquals(plan.label, "plan");
  // An unmark takes the label away and keeps its history.
  fold.apply(
    event("helm.mark", {
      label: "plan",
      op: "unmark",
      text: "",
      source: null,
      author: null,
      origin: { kind: "human", issuedBy: "alice" },
      supersedes: plan.seq,
    }),
  );
  assertEquals(fold.view().map((each) => each.label), ["pitch"]);
});

Deno.test("an overview names the descendant that is working", () => {
  const session = (id: string, parentId: string | null, status = "idle") =>
    ({
      id,
      parentId,
      title: id,
      status,
      statusDetail: null,
      archived: false,
      createdAt: "2026-01-01T00:00:00Z",
    }) as unknown as StoredSession;
  const working = new OverviewFold();
  working.apply(
    event(
      "assistant",
      claudeEvents.toolUse("Bash", "b", {
        command: "deno task test",
      }),
    ),
  );
  const failed = new OverviewFold();
  const overview = composeOverview(
    { session: session("root", null), fold: new OverviewFold() },
    [
      { session: session("a", "root", "working"), fold: working },
      { session: session("b", "a", "error"), fold: failed },
    ],
    null,
  );
  assertEquals(overview.status.working, [
    { sessionId: "a", title: "a", activity: "running deno task test" },
  ]);
  assertEquals(overview.status.counts.working, 1);
  assertEquals(overview.status.counts.error, 1);
  assertEquals(overview.members.map((m) => [m.sessionId, m.depth]), [
    ["a", 1],
    ["b", 2],
  ]);
  assertEquals(overview.needs.map((need) => need.kind), ["failed"]);
});

Deno.test("an archived descendant, and what is under it, is not in an overview", () => {
  const session = (id: string, parentId: string | null, archived = false) =>
    ({
      id,
      parentId,
      title: id,
      status: "error",
      statusDetail: null,
      archived,
      createdAt: "2026-01-01T00:00:00Z",
    }) as unknown as StoredSession;
  const overview = composeOverview(
    { session: session("root", null), fold: new OverviewFold() },
    [
      { session: session("a", "root", true), fold: new OverviewFold() },
      { session: session("a1", "a"), fold: new OverviewFold() },
      { session: session("b", "root"), fold: new OverviewFold() },
    ],
    null,
  );
  assertEquals(overview.members.map((m) => m.sessionId), ["b"]);
  assertEquals(overview.status.counts.error, 1);
  assertEquals(overview.needs.map((need) => need.sessionId), ["b"]);
});

Deno.test("the user marks the latest reply, and it shows as the pitch", async () => {
  const r = await rig();
  const id = await r.start();
  r.finish(id, "Here is the design. It is elegant.");
  await settle();
  const first = r.host.sessionOverview(id)!;
  assertEquals(first.marks, []);
  assertEquals(first.latest?.text, "Here is the design. It is elegant.");
  const marked = await r.execute({
    kind: "mark-message",
    sessionId: id,
    label: "Pitch",
    op: "mark",
    seq: first.latest!.seq,
  });
  assertEquals(marked.status, "succeeded", JSON.stringify(marked));
  const after = r.host.sessionOverview(id)!;
  assertEquals(after.marks.length, 1);
  assertEquals(after.marks[0].label, "pitch");
  assertEquals(after.marks[0].text, "Here is the design. It is elegant.");
  assertEquals(after.marks[0].origin, "human");
  assertEquals(after.marks[0].author, "agent");
  assertEquals(after.marks[0].version, 1);
  await r.host.stop();
});

Deno.test("only the user marks, and done-when only on the user's words", async () => {
  const r = await rig();
  const id = await r.start("make the tests green");
  r.finish(id, "On it.");
  await settle();
  const prompt = r.host.eventsAfter(id, 0).find((e) =>
    e.kind === "helm.prompt"
  )!;
  const reply = r.host.sessionOverview(id)!.latest!;
  const by = (issuedBy: string, command: Record<string, unknown>) =>
    r.host.execute({
      id: crypto.randomUUID(),
      issuedBy,
      kind: "mark-message",
      sessionId: id,
      op: "mark",
      ...command,
    } as never);
  for (const agent of ["helm", "session:other"]) {
    const refused = await by(agent, { label: "pitch", seq: reply.seq });
    assertEquals(refused.error?.code, "not-the-user");
  }
  const onAgent = await by("alice", { label: "done-when", seq: reply.seq });
  assertEquals(onAgent.error?.code, "done-when-is-yours");
  const onPrompt = await by("alice", { label: "done-when", seq: prompt.seq });
  assertEquals(onPrompt.status, "succeeded", JSON.stringify(onPrompt));
  assertEquals(r.host.sessionOverview(id)!.marks[0].author, "user");
  // helm's own prompt is not the user's words.
  const helms = r.store.appendEvent(id, {
    source: "helm",
    kind: "helm.prompt",
    role: "user",
    text: "carry on",
    toolName: null,
    toolUseId: null,
    parentToolUseId: null,
    native: { text: "carry on", issuedBy: "helm", origin: { kind: "system" } },
  });
  const onHelms = await by("alice", { label: "done-when", seq: helms.seq });
  assertEquals(onHelms.error?.code, "not-the-user");
  // A delta, or an event that is no message, is not a mark's source.
  const onNothing = await by("alice", { label: "pitch", seq: 9999 });
  assertEquals(onNothing.error?.code, "no-message");
  await r.host.stop();
});

Deno.test("a decision is the user's, and only on the current mark", async () => {
  const r = await rig();
  const id = await r.start();
  r.finish(id, "Pitch one.");
  await settle();
  const one = r.host.sessionOverview(id)!.latest!;
  await r.execute({
    kind: "mark-message",
    sessionId: id,
    label: "pitch",
    op: "mark",
    seq: one.seq,
  });
  const v1 = r.host.sessionOverview(id)!.marks[0];
  const decide = (issuedBy: string, mark: number, verdict = "approve") =>
    r.host.execute({
      id: crypto.randomUUID(),
      issuedBy,
      kind: "decide",
      sessionId: id,
      mark,
      verdict,
    } as never);
  assertEquals((await decide("session:x", v1.seq)).error?.code, "not-the-user");
  assertEquals((await decide("helm", v1.seq)).error?.code, "not-the-user");
  // The pitch is the session's own: it is decided on its card, not listed.
  assertEquals(r.host.sessionOverview(id)!.needs, []);
  r.finish(id, "Pitch two.");
  await settle();
  const two = r.host.sessionOverview(id)!.latest!;
  await r.execute({
    kind: "mark-message",
    sessionId: id,
    label: "pitch",
    op: "mark",
    seq: two.seq,
  });
  assertEquals((await decide("alice", v1.seq)).error?.code, "superseded");
  const v2 = r.host.sessionOverview(id)!.marks[0];
  assertEquals(v2.version, 2);
  assertEquals(v2.previous?.text, "Pitch one.");
  const revised = await r.host.execute({
    id: "d-1",
    issuedBy: "alice",
    kind: "decide",
    sessionId: id,
    mark: v2.seq,
    verdict: "revise",
    note: "too clever",
  } as never);
  assertEquals(revised.status, "succeeded", JSON.stringify(revised));
  assertEquals(
    r.host.sessionOverview(id)!.marks[0].decision?.verdict,
    "revise",
  );
  assertEquals(
    r.host.sessionOverview(id)!.marks[0].decision?.note,
    "too clever",
  );
  await r.host.stop();
});

Deno.test("marks and the latest reply are rebuilt from the log after a restart", async () => {
  const store = new Store(":memory:");
  const first = await rig({ store });
  const id = await first.start();
  first.finish(id, "The pitch.");
  await settle();
  const latest = first.host.sessionOverview(id)!.latest!;
  await first.execute({
    kind: "mark-message",
    sessionId: id,
    label: "pitch",
    op: "mark",
    seq: latest.seq,
  });
  // A delta in the log is gone once its message lands; the mark keeps its copy.
  first.driver.emit(id, claudeEvents.delta("Next…"));
  first.driver.emit(id, claudeEvents.assistant("Next thing."));
  first.driver.emit(id, claudeEvents.result("Next thing."));
  await settle();
  await first.host.stop();
  const second = await rig({ store });
  const overview = second.host.sessionOverview(id)!;
  assertEquals(overview.marks[0].text, "The pitch.");
  assertEquals(overview.marks[0].turnsAgo, 1);
  assertEquals(overview.latest?.text, "Next thing.");
  await second.host.stop();
});

Deno.test("a child's report and work show in its parent's overview", async () => {
  const r = await rig();
  const lead = await r.start();
  const child = await r.spawn(lead, { name: "the part" });
  await settle();
  // A page looking at the lead has its family's folds made.
  r.host.sessionOverview(lead);
  const notes: HostNotification[] = [];
  r.host.subscribe((note) => notes.push(note));
  r.driver.emit(
    child,
    claudeEvents.toolUse("Bash", "b1", { command: "deno task test" }),
  );
  await settle();
  const busy = r.host.sessionOverview(lead)!;
  assertEquals(busy.members.map((m) => m.sessionId), [child]);
  assertEquals(busy.members[0].activity, "running deno task test");
  const told = notes.filter((note) => note.type === "overview");
  assert(
    told.some((note) =>
      note.type === "overview" && note.sessionIds.includes(lead)
    ),
  );
  r.driver.emit(child, claudeEvents.toolResult("b1", "ok"));
  r.finish(child, "All green.\nDetails follow.");
  await settle();
  const done = r.host.sessionOverview(lead)!;
  assertEquals(done.members[0].report?.text, "All green.\nDetails follow.");
  assertEquals(done.members[0].activity, null);
  await r.host.stop();
});

Deno.test("landing tells uncommitted, committed and landed apart", async () => {
  const repo = tempRepo();
  try {
    const wt = `${repo.worktreesRoot}/feature`;
    git(repo.dir, "worktree", "add", "--quiet", "-b", "feature", wt);
    const where = () => landingOf(runCommand, wt);
    assertEquals((await where()).state, "nothing");
    assertEquals((await landingOf(runCommand, repo.dir)).state, "shared");
    Deno.writeTextFileSync(`${wt}/new.ts`, "x\n");
    assertEquals((await where()).state, "uncommitted");
    git(wt, "add", ".");
    git(wt, "commit", "--quiet", "-m", "work");
    const committed = await where();
    assertEquals([committed.state, committed.ahead, committed.branch], [
      "committed",
      1,
      "feature",
    ]);
    git(repo.dir, "merge", "--quiet", "--ff-only", "feature");
    assertEquals((await where()).state, "landed");
  } finally {
    repo.remove();
  }
});

Deno.test("a message marked mid-turn is this turn's, then one turn per exchange", () => {
  const said = event("assistant", claudeEvents.assistant("The pitch."));
  const fold = foldOverview([said, mark("pitch", "The pitch.", said.seq)]);
  assertEquals(fold.view()[0].turnsAgo, 0);
  fold.apply(event("result", claudeEvents.result("The pitch.")));
  assertEquals(fold.view()[0].turnsAgo, 0);
  fold.apply(
    event("helm.prompt", {
      text: "and?",
      origin: { kind: "human", issuedBy: "alice" },
    }),
  );
  fold.apply(event("assistant", claudeEvents.assistant("More.")));
  fold.apply(event("result", claudeEvents.result("More.")));
  assertEquals(fold.view()[0].turnsAgo, 1);
});

Deno.test("a turn that said nothing leaves the latest reply where it was", async () => {
  const r = await rig();
  const id = await r.start();
  r.finish(id, "A real answer.");
  await settle();
  r.store.appendEvent(id, {
    source: "helm",
    kind: "helm.error",
    role: "system",
    text: "Could not deliver",
    toolName: null,
    toolUseId: null,
    parentToolUseId: null,
    native: { message: "Could not deliver" },
  });
  // A fresh host reads it from the log.
  const again = await rig({ store: r.store });
  assertEquals(again.host.sessionOverview(id)!.latest?.text, "A real answer.");
  await r.host.stop();
  await again.host.stop();
});

Deno.test("a worktree only fast-forwarded to main has nothing landed", async () => {
  const repo = tempRepo();
  try {
    const wt = `${repo.worktreesRoot}/idle`;
    git(repo.dir, "worktree", "add", "--quiet", "-b", "idle", wt);
    Deno.writeTextFileSync(`${repo.dir}/more.ts`, "y\n");
    git(repo.dir, "add", ".");
    git(repo.dir, "commit", "--quiet", "-m", "main moves");
    git(wt, "merge", "--quiet", "--ff-only", "main");
    assertEquals((await landingOf(runCommand, wt)).state, "nothing");
  } finally {
    repo.remove();
  }
});

Deno.test("a mark knows whether the user typed to the session after its turn", () => {
  const said = event("assistant", claudeEvents.assistant("Done. Run x."));
  const end = event("result", claudeEvents.result("Done. Run x."));
  const report = event("helm.mark", {
    label: "report",
    op: "mark",
    text: "Done. Run x.",
    source: { from: said.seq, to: said.seq, turnEnd: end.seq },
    author: "agent",
    origin: { kind: "agent" },
    supersedes: null,
  });
  const fold = foldOverview([said, end, report]);
  assertEquals(fold.view()[0].repliedSince, false);
  // helm's own prompt and another session's are not the user moving on.
  fold.apply(event("helm.prompt", { text: "x", origin: { kind: "system" } }));
  fold.apply(event("helm.prompt", { text: "y", issuedBy: "session:abc" }));
  assertEquals(fold.view()[0].repliedSince, false);
  fold.apply(
    event("helm.prompt", {
      text: "done that",
      origin: { kind: "human", issuedBy: "alice" },
    }),
  );
  assertEquals(fold.view()[0].repliedSince, true);
});
