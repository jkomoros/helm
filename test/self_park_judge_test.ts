import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import type { Runner } from "../src/host/pulls.ts";
import type { CheckRunner } from "../src/host/lifecycle.ts";
import { parseJudge, refsIn } from "../src/host/waits.ts";
import { claudeEvents } from "./fake-driver.ts";
import { rig, settle } from "./bus-rig.ts";

type Rig = Awaited<ReturnType<typeof rig>>;

const tracker = Deno.makeTempDirSync({ prefix: "helm-tracker-" });
globalThis.addEventListener(
  "unload",
  () => Deno.removeSync(tracker, { recursive: true }),
);

const github: Runner = (program, args) => {
  const ok = (stdout: string) =>
    Promise.resolve({ ok: true, stdout, stderr: "" });
  if (program === "git" && args[0] === "remote") {
    return ok("git@github.com:acme/app.git\n");
  }
  if (program === "git" && args[0] === "rev-parse") return ok("origin/main\n");
  if (program === "git" && args[0] === "log") return ok("abc123 Bump (Dana)\n");
  if (program === "git") return ok("");
  if (program === "gh" && args[0] === "pr") {
    return ok(JSON.stringify({
      title: "Fix the parser",
      state: "OPEN",
      body: "Fixes it.",
      comments: [{ author: { login: "dana" }, body: "Approved, ship it." }],
    }));
  }
  return Promise.resolve({ ok: false, stdout: "", stderr: "no" });
};

/** Where each ticket read ran, and what it ran. */
const reads: { command: string[]; cwd: string }[] = [];

const tickets: CheckRunner = (command, options) => {
  reads.push({ command, cwd: options.cwd });
  return Promise.resolve({
    code: 0,
    stdout: `# ${command[2]}: The parser\n\nResolved: the fix is in.\n`,
    timedOut: false,
  });
};

const reader = {
  name: "Tickets",
  pattern: "\\btk-\\d+\\b",
  command: ["tickets", "show", "{ref}"],
  cwd: tracker,
};

async function judged(options: { calls?: number } = {}) {
  const r = await rig({
    run: github,
    waitCheck: tickets,
    selfPark: {
      enabled: true,
      judgeModel: "sonnet",
      judgeCallsPerDay: options.calls ?? 50,
      refReaders: [reader],
      deployTargets: {},
      releaseTargets: {},
    },
  });
  const id = await r.start();
  const call = await r.driver.tool(id, "park_until", {
    conditions: [{
      kind: "text",
      criteria: "Dana approves #7",
      refs: ["tk-12"],
    }],
    summary: "Dana's approval",
  });
  assertEquals(call.isError, false, call.text);
  r.finish(id, "Parked until Dana approves.");
  await settle();
  return { r, id, call };
}

/** Runs the judge once and answers it with `answer`; returns its prompt. */
async function judge(r: Rig, answer: unknown): Promise<string> {
  r.clock.now += 6 * 3_600_000 + 1000;
  await r.host.waitWatch.tick();
  for (let i = 0; i < 20; i++) await settle();
  const session =
    r.host.listSessions().filter((s) =>
      s.role === "claims" && s.title.startsWith("Wait judge:") &&
      s.status === "working"
    )[0];
  assert(session, "the judge was called");
  const prompt =
    r.host.eventsAfter(session.id, 0).find((e) => e.kind === "helm.prompt")!
      .text ?? "";
  r.driver.emit(session.id, claudeEvents.result(JSON.stringify(answer)));
  await settle();
  await r.host.waitWatch.settled();
  await settle();
  return prompt;
}

const woken = (r: Rig, id: string) =>
  r.driver.calls.flatMap((call) =>
    call.method === "prompt" && call.id === id ? [call.input.text] : []
  );

const record = (r: Rig, id: string) =>
  r.host.listSessions().find((s) => s.id === id)!;

Deno.test("refs name GitHub numbers, readers' refs and links helm cannot read", () => {
  assertEquals(
    refsIn(
      [
        "https://github.com/acme/app/pull/7",
        "other/lib#3 and #9, tk-12",
        "https://example.com/doc",
      ],
      "acme/app",
      [reader],
    ),
    {
      github: [
        { repo: "acme/app", number: 7 },
        { repo: "other/lib", number: 3 },
        { repo: "acme/app", number: 9 },
      ],
      read: [{ reader, ref: "tk-12" }],
      other: ["https://example.com/doc"],
    },
  );
  assertEquals(parseJudge("not json").verdict, "cant-tell");
});

Deno.test("the judge reads the evidence, and its met wakes on its quote", async () => {
  const { r, id, call } = await judged();
  assertStringIncludes(call.text, "a judge model reads, every 6h");
  // Not before six hours.
  await r.host.waitWatch.tick();
  await settle();
  assertEquals(
    r.host.listSessions().filter((s) => s.title.startsWith("Wait judge:")),
    [],
  );
  const prompt = await judge(r, {
    verdict: "met",
    quote: "dana: Approved, ship it.",
    reason: "Dana approved it.",
  });
  assertStringIncludes(prompt, "Dana approves #7");
  assertStringIncludes(prompt, "== acme/app#7 ==");
  assertStringIncludes(prompt, "Fix the parser [OPEN]");
  assertStringIncludes(prompt, "== tk-12 ==");
  assertStringIncludes(prompt, "# tk-12: The parser");
  assertEquals(reads.at(-1), {
    command: ["tickets", "show", "tk-12"],
    cwd: tracker,
  });
  assertStringIncludes(prompt, "abc123 Bump (Dana)");
  assertStringIncludes(prompt, "Parked until Dana approves.");
  const [wake] = woken(r, id);
  assertStringIncludes(wake, "Dana approved it. — “dana: Approved, ship it.”");
  await r.host.stop();
});

Deno.test("a met whose quote is not in the evidence is not-yet", async () => {
  const { r, id } = await judged();
  await judge(r, {
    verdict: "met",
    quote: "Merged by Dana",
    reason: "It merged.",
  });
  assertEquals(woken(r, id), []);
  const last = record(r, id).wait!.conditions[0].last!;
  assertEquals(last.verdict, "not-yet");
  assertStringIncludes(last.reason, "its quote is not in what helm showed it");
  await r.host.stop();
});

Deno.test("needs-user puts it in Needs you; three cant-tells say helm cannot see", async () => {
  const { r, id } = await judged();
  for (let i = 0; i < 3; i++) {
    await judge(r, { verdict: "cant-tell", reason: "Nothing says." });
  }
  assertEquals(
    record(r, id).wait?.problem,
    "helm can't see enough: Wake now or add a link",
  );
  assertEquals(record(r, id).asks, false);
  await judge(r, {
    verdict: "needs-user",
    reason: "Dana asked you a question.",
  });
  const after = record(r, id);
  assertEquals(after.asks, true);
  assertStringIncludes(
    (after.awaits as { action: string }).action,
    "Dana asked you a question.",
  );
  await r.host.stop();
});

Deno.test("no judge call past the day's budget, or while the family is throttled", async () => {
  const { r, id } = await judged({ calls: 1 });
  await judge(r, { verdict: "not-yet", reason: "Not yet." });
  r.clock.now += 7 * 3_600_000;
  await r.host.waitWatch.tick();
  await settle();
  const judges = () =>
    r.host.listSessions().filter((s) => s.title.startsWith("Wait judge:"))
      .length;
  assertEquals(judges(), 1);
  const second = await judged();
  await second.r.execute({
    kind: "answer-burn",
    sessionId: second.id,
    throttle: true,
  });
  second.r.clock.now += 7 * 3_600_000;
  await second.r.host.waitWatch.tick();
  await settle();
  assertEquals(
    second.r.host.listSessions().filter((s) =>
      s.title.startsWith("Wait judge:")
    ).length,
    0,
  );
  await r.host.stop();
  await second.r.host.stop();
  assert(id);
});
