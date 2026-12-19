// "Something happened": the router finds the session news is for, or
// proposes a new one, and only answers; the user sends (route.ts).
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { parseRoute } from "../src/host/route.ts";
import { routeCandidates } from "../src/shared/session-match.ts";
import type { SessionRecord } from "../src/host/types.ts";
import { claudeEvents } from "./fake-driver.ts";
import { rig, settle } from "./bus-rig.ts";

type Rig = Awaited<ReturnType<typeof rig>>;

const NOW = Date.parse("2026-03-01T12:00:00Z");

function session(
  id: string,
  title: string,
  extra: Partial<SessionRecord> = {},
): SessionRecord {
  return {
    id,
    title,
    cwd: `/code/${id}`,
    repoRoot: `/code/${id}`,
    groupRoot: null,
    archived: false,
    role: null,
    updatedAt: new Date(NOW - 3600_000).toISOString(),
    ...extra,
  } as unknown as SessionRecord;
}

Deno.test("the pre-filter: word fits in any repository first, then recent live ones", () => {
  const list = [
    session("deploy", "Fix the staging deploy pipeline"),
    session("docs", "Rewrite the onboarding docs", {
      updatedAt: new Date(NOW - 60_000).toISOString(),
    }),
    session("old", "Staging deploy cleanup", {
      archived: true,
      updatedAt: new Date(NOW - 30 * 86400_000).toISOString(),
    }),
    session("judge", "Route: staging deploy", { role: "claims" }),
    session("quiet", "Billing export", {
      updatedAt: new Date(NOW - 86400_000).toISOString(),
    }),
  ];
  const found = routeCandidates(
    "Sam says the staging deploy is failing again",
    list,
    NOW,
  );
  assertEquals(found.map((each) => each.session.id), [
    "deploy",
    "docs",
    "quiet",
  ]);
  assert(found[0].score > 0);
  assertEquals(found[1].score, 0);
  assertEquals(routeCandidates("x", list, NOW, 2).length, 2);
});

Deno.test("the router's answer is read: known ids, at most three; a proposal only offered directories", () => {
  assertEquals(
    parseRoute(
      'ok {"picks":[{"id":"b","reason":"about its deploy"},{"id":"zz"},"a","b"]}',
      ["a", "b"],
      [],
    ),
    {
      picks: [{ sessionId: "b", reason: "about its deploy" }, {
        sessionId: "a",
        reason: "",
      }],
      proposed: null,
    },
  );
  assertEquals(
    parseRoute(
      '{"picks":[],"new":{"directory":"/code/app/","title":"Reply to Sam","reason":"new ask"}}',
      ["a"],
      ["/code/app"],
    ),
    {
      picks: [],
      proposed: { cwd: "/code/app", title: "Reply to Sam", reason: "new ask" },
    },
  );
  assertEquals(
    parseRoute(
      '{"picks":[],"new":{"directory":"/elsewhere","title":"T"}}',
      [],
      ["/code/app"],
    )?.proposed?.cwd,
    null,
  );
  assertEquals(parseRoute("no idea", ["a"], []), null);
});

const routers = (r: Rig) =>
  r.host.listSessions().filter((s) =>
    s.role === "claims" && s.title.startsWith("Route:")
  );

/** Two sessions with telling titles. */
async function two(r: Rig) {
  const deploy = await r.start("fix the staging deploy");
  const docs = await r.start("rewrite the docs");
  await r.execute({
    kind: "rename",
    sessionId: deploy,
    title: "Staging deploy pipeline",
  });
  await r.execute({
    kind: "rename",
    sessionId: docs,
    title: "Onboarding docs",
  });
  r.finish(deploy, "The pipeline is green again.");
  r.finish(docs, "Docs drafted.");
  await settle();
  return { deploy, docs };
}

/** Routes `text`, answering the router with `answer` once it starts. */
async function route(
  r: Rig,
  text: string,
  answer?: unknown,
  files?: string[],
) {
  const before = routers(r).length;
  const receipt = r.execute({
    kind: "route",
    text,
    ...(files ? { files } : {}),
  });
  if (answer !== undefined) {
    for (let i = 0; i < 20 && routers(r).length === before; i++) await settle();
    const [router] = routers(r).slice(before);
    assert(router, "a router started");
    r.driver.emit(
      router.id,
      claudeEvents.result(
        typeof answer === "string" ? answer : JSON.stringify(answer),
      ),
    );
  }
  return await receipt;
}

Deno.test("the router picks a session; it runs archived, and sends nothing", async () => {
  const r = await rig();
  const { deploy, docs } = await two(r);
  const prompts = () =>
    r.driver.calls.filter((call) => call.method === "prompt").length;
  const sent = prompts();
  const receipt = await route(
    r,
    "Sam says the staging deploy broke again after the merge",
    { picks: [{ id: deploy, reason: "It owns the staging deploy" }] },
    ["log.png"],
  );
  assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
  assertEquals(receipt.sessionId, null);
  assertEquals(receipt.result?.via, "agent");
  assertEquals(receipt.result?.picks, [
    { sessionId: deploy, reason: "It owns the staging deploy" },
  ]);
  const [router] = routers(r);
  assert(router.archived, "kept out of the sidebar");
  const prompt =
    (r.host.eventsAfter(router.id, 0).find((e) => e.kind === "helm.prompt")!
      .native as { text: string }).text;
  assertStringIncludes(prompt, "Sam says the staging deploy broke");
  assertStringIncludes(prompt, "Attached: log.png");
  assertStringIncludes(prompt, "Staging deploy pipeline");
  assertStringIncludes(prompt, "Onboarding docs");
  assertEquals(prompts(), sent, "nothing sent to the sessions");
  assertEquals(
    r.host.eventsAfter(docs, 0).filter((e) => e.kind === "helm.prompt").length,
    1,
  );
  await r.host.stop();
});

Deno.test("the router proposes a new session when none owns the news", async () => {
  const r = await rig();
  await two(r);
  const receipt = await route(r, "A new customer asked for a CSV export", {
    picks: [],
    new: { directory: "/nowhere", title: "CSV export", reason: "New ask" },
  });
  assertEquals(receipt.result?.picks, []);
  assertEquals(receipt.result?.proposed, {
    cwd: null,
    title: "CSV export",
    reason: "New ask",
  });
  await r.host.stop();
});

Deno.test("a garbled answer falls back to the word match", async () => {
  const r = await rig();
  const { deploy } = await two(r);
  const receipt = await route(r, "staging deploy pipeline is red", "hmm");
  assertEquals(receipt.result?.via, "words");
  assertEquals(
    (receipt.result?.picks as { sessionId: string }[])[0].sessionId,
    deploy,
  );
  await r.host.stop();
});

Deno.test("with every account blocked, no router: the word match answers", async () => {
  const r = await rig();
  const { deploy } = await two(r);
  const busy = await r.start("something else");
  r.driver.emit(busy, {
    type: "result",
    subtype: "success",
    is_error: true,
    result: `Claude AI usage limit reached|${(r.clock.now + 3600_000) / 1000}`,
  });
  await settle();
  const receipt = await route(r, "staging deploy pipeline is red");
  assertEquals(routers(r).length, 0);
  assertEquals(receipt.result?.via, "words");
  assertEquals(
    (receipt.result?.picks as { sessionId: string }[])[0].sessionId,
    deploy,
  );
  const none = await route(r, "the quarterly invoice arrived");
  assertEquals(none.result?.picks, []);
  assert(none.result?.proposed);
  await r.host.stop();
});

Deno.test("only the user routes", async () => {
  const r = await rig();
  await two(r);
  const receipt = await r.host.execute({
    id: "agent-route",
    issuedBy: "session:x",
    kind: "route",
    text: "staging deploy",
  });
  assertEquals(receipt.status, "failed");
  assertEquals(receipt.error?.code, "not-the-user");
  await r.host.stop();
});

Deno.test("Send: the news reaches the picked session as the user's own message, bringing it back", async () => {
  const r = await rig();
  const { deploy } = await two(r);
  await r.execute({ kind: "archive", sessionId: deploy, archived: true });
  const picked = await route(r, "staging deploy pipeline is red", {
    picks: [{ id: deploy, reason: "Its pipeline" }],
  });
  assertEquals(
    (picked.result?.picks as { sessionId: string }[])[0].sessionId,
    deploy,
  );
  const sent = await r.execute({
    kind: "prompt",
    sessionId: deploy,
    text: "staging deploy pipeline is red",
  });
  assertEquals(sent.status, "succeeded", JSON.stringify(sent));
  const after = r.host.listSessions().find((s) => s.id === deploy)!;
  assertEquals(after.archived, false);
  const prompt = r.host.eventsAfter(deploy, 0).filter((e) =>
    e.kind === "helm.prompt"
  ).at(-1)!.native as { origin: { kind: string }; text: string };
  assertEquals(prompt.origin.kind, "human");
  assertStringIncludes(prompt.text, "staging deploy pipeline is red");
  await r.host.stop();
});
