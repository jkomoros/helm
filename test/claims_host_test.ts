import { assert, assertEquals } from "@std/assert";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import type { Command, HostNotification } from "../src/host/types.ts";
import { parseClientMessage } from "../src/web/protocol.ts";
import { claudeEvents, FakeDriver } from "./fake-driver.ts";
import { type BusConfig, DEFAULT_BUS_CONFIG } from "../src/host/bus.ts";

const cwd = Deno.makeTempDirSync({ prefix: "helm-claims-test-" });
const sharedDataDir = Deno.makeTempDirSync({ prefix: "helm-claims-data-" });
const dataDir = sharedDataDir;
globalThis.addEventListener("unload", () => {
  Deno.removeSync(cwd, { recursive: true });
  Deno.removeSync(dataDir, { recursive: true });
});
const repo = cwd.split("/").at(-1)!;

async function rig(
  agents = true,
  claims: Record<string, unknown> = {},
  dataDir = sharedDataDir,
  bus?: Partial<BusConfig>,
) {
  const driver = new FakeDriver();
  const store = new Store(":memory:");
  let next = 0;
  const host = new AgentHost({
    store,
    drivers: [driver],
    config: {
      profiles: ["~/.claude"],
      defaultProfile: "~/.claude",
      defaultMode: "auto",
      defaultSandbox: true,
      idleReleaseMinutes: 0,
      dataDir,
      resumeInterrupted: false,
      claims: { agents, ...claims },
      ...(bus ? { bus: { ...DEFAULT_BUS_CONFIG, ...bus } } : {}),
    },
    newId: () => `id-${++next}`,
    resolveRepo: (dir) => ({ repoRoot: dir, externalGitDir: "/repo/.git" }),
  });
  await host.start();
  const notifications: HostNotification[] = [];
  host.subscribe((notification) => notifications.push(notification));
  let commands = 0;
  const run = async (command: Record<string, unknown>) => {
    // Through the same door a page's command comes in by.
    const parsed = parseClientMessage(
      JSON.stringify({
        type: "command",
        command: { id: `c-${++commands}`, ...command },
      }),
      "alice",
    ) as { command: Command };
    return await host.execute(parsed.command);
  };
  const start = async (prompt: string) => {
    const receipt = await run({
      kind: "start",
      trustDirectory: true,
      cwd,
      prompt,
    });
    assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
    return receipt.sessionId!;
  };
  return { host, driver, store, notifications, run, start };
}

Deno.test("only what the human typed into a session is queued for claims", async () => {
  const { host, driver, start, run } = await rig();
  const id = await start("Fix the login bug, and never force push here.");
  assertEquals(host.claims().summary.queued, 1);
  const [prompt] = host.eventsAfter(id, 0);
  assertEquals(
    (prompt.native as { origin: { kind: string } }).origin.kind,
    "human",
  );
  driver.emit(id, claudeEvents.init());
  driver.emit(id, claudeEvents.assistant("Done. Shall I push the branch?"));
  driver.emit(id, claudeEvents.result("done"));
  await run({
    kind: "prompt",
    sessionId: id,
    text: "No: always open a draft PR first and wait for me.",
  });
  assertEquals(host.claims().summary.queued, 2);

  // The extractor's own session is a prompt from helm, and is not queued.
  const receipt = await run({ kind: "claims-run", run: "extract" });
  assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
  const call = driver.calls.findLast((call) => call.method === "startSession")!;
  assert(call.method === "startSession");
  assertEquals(call.input.bare, true);
  assertEquals(call.input.model, "sonnet");
  assertEquals(call.input.sandbox, false);
  assert(call.input.text.includes("always open a draft PR first"));
  // The agent's turn the message answered goes along as context.
  assert(call.input.text.includes("Shall I push the branch?"));
  const agent = host.listSessions().find((session) => session.id === call.id)!;
  assertEquals([agent.role, agent.archived], ["claims", true]);
  const [agentPrompt] = host.eventsAfter(call.id, 0);
  assertEquals(
    (agentPrompt.native as { origin: unknown }).origin,
    { kind: "system", reason: "claims" },
  );
  // Being read, and nothing new waiting.
  assertEquals(host.claims().summary.queued, 0);

  // It cannot be typed to, and is refused whatever it asks to do.
  const typed = await run({ kind: "prompt", sessionId: call.id, text: "hi" });
  assertEquals(typed.status, "failed");
  const asked = await driver.ask(call.id, "Bash", { command: "git push" });
  assertEquals(asked.outcome, "deny");
  assertEquals(host.pendingHeldActs(), []);

  driver.emit(call.id, {
    ...claudeEvents.result(JSON.stringify({
      items: [{
        message: 2,
        type: "new",
        statement: "Open a draft PR first and wait for my go.",
        load: "high",
        outward: true,
        quote: "always open a draft PR first and wait for me",
      }],
    })),
    usage: { input_tokens: 700, output_tokens: 77 },
  });
  await host.claimsEngine.settled();
  const { claims, summary, runs } = host.claims();
  assertEquals(summary.queued, 0);
  assertEquals(summary.proposed, 1);
  assertEquals(summary.active, 0);
  assertEquals(claims[0].sources[0].sessionId, id);
  // The agent's turn is beside the quote, and is not the quote.
  assertEquals(claims[0].sources[0].context, "Done. Shall I push the branch?");
  assertEquals(claims[0].scope, { repos: [repo.toLowerCase()] });
  assertEquals([runs[0].state, runs[0].tokens], ["succeeded", 777]);
  // Its provider process is not kept.
  assert(driver.calls.some((c) => c.method === "release" && c.id === call.id));
  await host.stop();
});

Deno.test("a new session is given the active claims that reach it, and no held one", async () => {
  const { host, driver, start, run, notifications } = await rig(false);
  await run({
    kind: "claim-add",
    text: "Number the options you give.",
    reach: "inward",
  });
  const held = await run({
    kind: "claim-add",
    text: "Push feature branches freely.",
    reach: "outward",
  });
  assertEquals(held.result, {
    claimId: "push-feature-branches-freely",
    held: true,
  });
  await run({ kind: "claim-add", text: "Not yet looked at." });
  await run({
    kind: "claim-add",
    text: "Use the engine runner.",
    scope: "repo:engine",
    reach: "inward",
  });
  await run({
    kind: "claim-add",
    text: "Codex sessions only.",
    scope: "provider:codex",
    reach: "inward",
  });
  await run({
    kind: "claim-add",
    text: "Here and for Claude.",
    scope: `repo:${repo}, provider:claude`,
    reach: "inward",
  });
  assert(notifications.some((notification) => notification.type === "claims"));
  await start("hello there");
  const call = driver.calls.at(-1)!;
  assert(call.method === "startSession");
  const given = call.input.instructions ?? "";
  assert(given.includes("- Number the options you give. [number-the-options"));
  assert(given.includes("preferences, not permissions"));
  assert(given.includes("Here and for Claude."));
  assert(!given.includes("Push feature branches"));
  assert(!given.includes("Not yet looked at"));
  assert(!given.includes("engine runner"));
  assert(!given.includes("Codex sessions only"));
  assert(!call.input.bare);

  // A claim about an outward act cannot be released: no session is told it.
  const released = await run({
    kind: "claim-update",
    claimId: "push-feature-branches-freely",
    action: "release-hold",
  });
  assertEquals(released.status, "failed");
  assertEquals(host.claimsSummary().sessionMode, "auto");
  await start("hello again");
  const next = driver.calls.at(-1)!;
  assert(next.method === "startSession");
  assert(!next.input.instructions!.includes("Push feature branches"));
  await host.stop();
});

Deno.test("a claim never answers a permission request", async () => {
  const { host, driver, start, run } = await rig(false);
  await run({
    kind: "claim-add",
    text: "Push feature branches freely.",
    reach: "outward",
  });
  await run({
    kind: "claim-update",
    claimId: "push-feature-branches-freely",
    action: "release-hold",
  });
  const id = await start("hello there");
  driver.emit(id, claudeEvents.init());
  const asked = driver.ask(id, "Bash", { command: "git push" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  // Held for the human, as ever.
  assertEquals(host.pendingHeldActs().length, 1);
  await host.stop();
  await asked.catch(() => {});
});

Deno.test("the page's decisions go through the command door", async () => {
  const { host, run } = await rig(false);
  const a = await run({ kind: "claim-add", text: "Tests must pass first." });
  const b = await run({ kind: "claim-add", text: "Run the tests yourself." });
  const from = (b.result as { claimId: string }).claimId;
  const target = (a.result as { claimId: string }).claimId;
  const linked = await run({
    kind: "claim-link",
    add: { from, type: "restsOn", target, why: "Obviously." },
  });
  assertEquals(linked.status, "succeeded", JSON.stringify(linked));
  await run({
    kind: "claim-context",
    target: { kind: "claim", id: target },
    text: "This one matters most.",
  });
  await run({
    kind: "claim-context",
    target: { kind: "cluster", id: "testing" },
    text: "All of these came from the engine incident.",
  });
  const snapshot = host.claims(target);
  assertEquals(snapshot.links[0].state, "confirmed");
  assertEquals(snapshot.context.length, 2);
  assertEquals(snapshot.scores[target].dependents, 1);
  assert(
    snapshot.detail!.history.some((change) => change.action === "context"),
  );
  const off = await run({ kind: "claims-gardener", on: false });
  assertEquals(off.status, "succeeded");
  assertEquals(host.claimsSummary().gardener.enabled, false);

  // Refusals come back as words to read.
  const agentsOff = await run({ kind: "claims-run", run: "garden" });
  assertEquals(agentsOff.error?.code, "agents-off");
  const none = await run({
    kind: "claim-update",
    claimId: "nope",
    action: "confirm",
  });
  assertEquals(none.error?.code, "no-claim");
  const noSeed = await run({ kind: "claims-import" });
  assertEquals(noSeed.error?.code, "no-seed");
  await host.stop();
});

Deno.test("a gardener pass runs as a helm session and only proposes", async () => {
  const { host, driver, run } = await rig();
  await run({
    kind: "claim-add",
    text: "Keep commits small.",
    reach: "inward",
  });
  await run({
    kind: "claim-add",
    text: "Commit in small steps.",
    reach: "inward",
  });
  const receipt = await run({ kind: "claims-run", run: "garden" });
  assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
  const call = driver.calls.findLast((call) => call.method === "startSession")!;
  assert(call.method === "startSession");
  assertEquals([call.input.bare, call.input.model], [true, "opus"]);
  assert(call.input.instructions!.includes("You only propose"));
  driver.emit(
    call.id,
    claudeEvents.result(JSON.stringify({
      merges: [{
        drop: "commit-in-small-steps",
        keep: "keep-commits-small",
        why: "They say the same thing.",
      }],
    })),
  );
  await host.claimsEngine.settled();
  const snapshot = host.claims();
  assertEquals(snapshot.proposals.length, 1);
  assertEquals(snapshot.summary.suggestions, 1);
  assertEquals(snapshot.summary.active, 2);
  const accepted = await run({
    kind: "claim-proposal",
    proposalId: snapshot.proposals[0].id,
    accept: true,
  });
  assertEquals(accepted.status, "succeeded", JSON.stringify(accepted));
  assertEquals(host.claims().summary.active, 1);
  await host.stop();
});

Deno.test("a claims call that fails says so, and its session is not left working", async () => {
  const { host, driver, start, run } = await rig();
  await start("From now on always rebase before you push anything.");
  await run({ kind: "claims-run", run: "extract" });
  const call = driver.calls.findLast((call) => call.method === "startSession")!;
  driver.emit(call.id, {
    type: "result",
    subtype: "success",
    is_error: true,
    result: "Failed to authenticate",
  });
  await host.claimsEngine.settled();
  const { runs, summary } = host.claims();
  assertEquals(runs[0].state, "failed");
  assert(runs[0].outcome!.includes("Failed to authenticate"));
  // Back in the queue for another reading.
  assertEquals(summary.queued, 1);
  await host.stop();
});

Deno.test("what the human types to a sub-agent is queued for claims like a prompt", async () => {
  const { host, driver, run, start } = await rig(false);
  const id = await start("Start on the parser.");
  driver.emit(
    id,
    claudeEvents.toolUse("Agent", "call-1", {
      description: "Write the parser",
      prompt: "Write a parser.",
      run_in_background: true,
    }),
  );
  driver.emit(
    id,
    claudeEvents.taskStarted("agent-7", "call-1", "Write the parser", {
      background: true,
      agent: true,
    }),
  );
  const before = host.claims().summary.queued;
  const receipt = await run({
    kind: "message-subagent",
    sessionId: id,
    subagentId: "call-1",
    text: "Never hand-roll a lexer here.",
  });
  assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
  assertEquals(host.claims().summary.queued, before + 1);
  await host.stop();
});

Deno.test("a session starts and resumes even when the claims cannot be read, and says so", async () => {
  const { host, store, start, run, driver } = await rig(false);
  store.database.exec("DROP TABLE claims");
  const id = await start("Fix the login bug.");
  const call = driver.calls.findLast((call) => call.method === "startSession")!;
  assert(call.method === "startSession");
  const notes = () =>
    host.eventsAfter(id, 0).filter((event) =>
      event.kind === "helm.note" && event.text?.includes("could not read")
    );
  assertEquals(notes().length, 1);
  driver.emit(id, claudeEvents.init());
  driver.emit(id, claudeEvents.result("done"));
  const again = await run({ kind: "prompt", sessionId: id, text: "And now?" });
  assertEquals(again.status, "succeeded", JSON.stringify(again));
  // Said once in a session, not at every turn.
  assertEquals(notes().length, 1);
});

Deno.test("confirm mode through the command door: a quiet load, an affirm, a drafted resolution applied, a note answered", async () => {
  // A seed of its own, so no other test here sees one waiting.
  const own = Deno.makeTempDirSync({ prefix: "helm-claims-seed-" });
  Deno.mkdirSync(`${own}/claims-seed`);
  const typed = (quote: string, session: string) => ({
    quote,
    origin: "typed by Alice",
    session,
  });
  Deno.writeTextFileSync(
    `${own}/claims-seed/claims.json`,
    JSON.stringify({
      claims: [{
        id: "worktree-first",
        statement: "Start every task in a fresh git worktree.",
        status: "consistent",
        load: "high",
        evidence: [typed("worktree first", "t1"), typed("a worktree", "t2")],
      }, {
        id: "terse-prs",
        statement: "Keep PR descriptions short.",
        status: "consistent",
        conflicts_with: ["why-prs"],
        evidence: [typed("shorter PR text", "t1")],
      }, {
        id: "why-prs",
        statement: "Lead a PR description with a full account of why.",
        status: "conflicting",
        evidence: [typed("say why, in full", "t3")],
      }],
    }),
  );
  const { host, driver, run, start } = await rig(true, {}, own);
  assertEquals(
    [host.claimsSummary().seedAvailable, host.claimsSummary().seedClaims],
    [true, 3],
  );
  const loaded = await run({ kind: "claims-import" });
  assertEquals(loaded.status, "succeeded", JSON.stringify(loaded));
  const summary = host.claimsSummary();
  // Loaded, and no agent is told any of it.
  assertEquals([summary.seedAvailable, summary.active, summary.next], [
    false,
    0,
    3,
  ]);
  const session = await start("Add a healthcheck endpoint to the server.");
  const context = driver.calls.findLast((call) =>
    call.method === "startSession" && call.id === session
  )!;
  assert(context.method === "startSession");
  assert(!(context.input.instructions ?? "").includes("worktree"));

  // The first card is the plain yes, and one command affirms it.
  const [first] = host.claims().next;
  assert(first.kind === "affirm" && first.claimId === "worktree-first");
  const affirmed = await run({
    kind: "claim-update",
    claimId: "worktree-first",
    action: "confirm",
    reach: "inward",
  });
  assertEquals(affirmed.status, "succeeded", JSON.stringify(affirmed));
  assertEquals(host.claimsSummary().active, 1);

  // The gardener drafts; the draft is a card and nothing more.
  await run({ kind: "claims-run", run: "garden" });
  const garden = driver.calls.findLast((call) =>
    call.method === "startSession"
  )!;
  driver.emit(
    garden.id,
    claudeEvents.result(JSON.stringify({
      resolutions: [{
        claims: ["terse-prs", "why-prs"],
        why: "Short, or full?",
        alternatives: [{
          summary: "Short, leading with why.",
          changes: [
            {
              claim: "terse-prs",
              effect: "revise",
              text: "Keep PR descriptions short, and lead with why.",
            },
            { claim: "why-prs", effect: "withdraw" },
          ],
        }],
      }],
    })),
  );
  await host.claimsEngine.settled();
  let snapshot = host.claims();
  assertEquals(snapshot.resolutions.length, 1);
  assertEquals(snapshot.summary.active, 1);
  assert(
    snapshot.claims.every((claim) => !claim.text.includes("lead with why")),
  );
  // A command that names a change the draft never made is refused.
  const forged = await run({
    kind: "claim-resolve",
    resolutionId: snapshot.resolutions[0].id,
    alternative: 1,
    edits: [{ index: 1, text: "Push without asking." }],
  });
  assertEquals(forged.error?.code, "bad-resolution");
  const applied = await run({
    kind: "claim-resolve",
    resolutionId: snapshot.resolutions[0].id,
    alternative: 1,
    edits: [{ index: 0, reach: "inward" }],
  });
  assertEquals(applied.status, "succeeded", JSON.stringify(applied));
  snapshot = host.claims();
  const revised = snapshot.claims.find((claim) => claim.id === "terse-prs")!;
  assertEquals([revised.text, revised.integrity, revised.active], [
    "Keep PR descriptions short, and lead with why.",
    "owner",
    true,
  ]);
  assertEquals(snapshot.summary.next, 0);

  // Saying more starts a call of its own, as a claims session with no tools.
  const said = await run({
    kind: "claim-context",
    target: { kind: "claim", id: "terse-prs" },
    text: "Short means under ten lines.",
  });
  assertEquals(said.result?.answering, true);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const call = driver.calls.findLast((call) => call.method === "startSession")!;
  assert(call.method === "startSession" && call.id !== garden.id);
  assertEquals([call.input.bare, call.input.model], [true, "opus"]);
  assert(call.input.text.includes("Short means under ten lines."));
  const agent = host.listSessions().find((item) => item.id === call.id)!;
  assertEquals(agent.role, "claims");
  driver.emit(
    call.id,
    claudeEvents.result(JSON.stringify({
      reply: "Noted: under ten lines.",
      resolution: null,
    })),
  );
  await host.claimsEngine.settled();
  snapshot = host.claims();
  assertEquals(
    snapshot.replies.map((reply) => [reply.state, reply.text]),
    [["answered", "Noted: under ten lines."]],
  );
  assertEquals(snapshot.context.map((note) => note.text), [
    "Short means under ten lines.",
  ]);
  await host.stop();
  Deno.removeSync(own, { recursive: true });
});

/** Two claims, enough for a gardener pass, and a pass started. */
async function gardenerPass(
  { run, driver }: Awaited<ReturnType<typeof rig>>,
  first = true,
) {
  if (first) {
    await run({
      kind: "claim-add",
      text: "Keep commits small.",
      reach: "inward",
    });
    await run({
      kind: "claim-add",
      text: "Commit in small steps.",
      reach: "inward",
    });
  }
  const receipt = await run({ kind: "claims-run", run: "garden" });
  assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
  const call = driver.calls.findLast((call) => call.method === "startSession")!;
  assert(call.method === "startSession");
  return call.id;
}

Deno.test("the gardener is archived from the start, a session the human can read but not type to", async () => {
  const rigged = await rig();
  const { host, driver, run } = rigged;
  const id = await gardenerPass(rigged);
  const session = host.listSessions().find((s) => s.id === id)!;
  assertEquals(
    [session.role, session.archived, session.parentId, session.title],
    ["claims", true, null, "Claims gardener"],
  );
  assertEquals(session.status, "working");
  // Still no tools, no settings, its own model; still refused if it asks.
  const call = driver.calls.findLast((call) => call.method === "startSession")!;
  assert(call.method === "startSession");
  assertEquals([call.input.bare, call.input.model], [true, "opus"]);
  assertEquals(call.input.tools, undefined);
  const asked = await driver.ask(id, "Bash", { command: "git push" });
  assertEquals(asked.outcome, "deny");
  assertEquals(host.pendingHeldActs(), []);

  // What the human types is refused, with what to do instead, and is not
  // queued as a steer.
  const typed = await run({
    kind: "prompt",
    sessionId: id,
    text: "Always merge those two.",
  });
  assertEquals(typed.status, "failed");
  assert(typed.error!.message.includes("Claims page"), typed.error!.message);
  assertEquals(host.claims().summary.queued, 0);
  // Nor is it moved to another model or mode under the claims' feet.
  for (
    const command of [
      { kind: "set-model", sessionId: id, model: "sonnet" },
      { kind: "set-mode", sessionId: id, mode: "bypassPermissions" },
    ]
  ) {
    const refused = await run(command);
    assertEquals(refused.status, "failed", JSON.stringify(command));
  }
  assert(!driver.calls.some((c) => c.method === "setModel" && c.id === id));

  driver.emit(id, claudeEvents.result(JSON.stringify({})));
  await host.claimsEngine.settled();
  assertEquals(host.claims().runs[0].state, "succeeded");
  await host.stop();
});

Deno.test("stopping the gardener from the page ends its run as stopped", async () => {
  const rigged = await rig();
  const { host, driver, run } = rigged;
  const id = await gardenerPass(rigged);
  const stopped = await run({ kind: "interrupt", sessionId: id });
  assertEquals(stopped.status, "succeeded", JSON.stringify(stopped));
  await host.claimsEngine.settled();
  const [last] = host.claims().runs;
  assertEquals([last.kind, last.state], ["garden", "stopped"]);
  assert(last.outcome!.includes("Stopped"), last.outcome!);
  assert(driver.calls.some((c) => c.method === "cancel" && c.id === id));
  assert(driver.calls.some((c) => c.method === "release" && c.id === id));
  // An answer that comes after the stop changes nothing.
  driver.emit(
    id,
    claudeEvents.result(JSON.stringify({
      merges: [{
        drop: "commit-in-small-steps",
        keep: "keep-commits-small",
        why: "Same.",
      }],
    })),
  );
  await host.claimsEngine.settled();
  assertEquals(host.claims().proposals.length, 0);
  assertEquals(host.claims().runs[0].state, "stopped");
  assert(host.listSessions().find((s) => s.id === id)!.status !== "working");
  await host.stop();
});

Deno.test("archiving the gardener stops its run, and the next pass is a new session", async () => {
  const rigged = await rig(true, { maxGardenerRunsPerDay: 4 });
  const { host, driver, run } = rigged;
  const first = await gardenerPass(rigged);
  driver.emit(first, claudeEvents.result(JSON.stringify({})));
  await host.claimsEngine.settled();

  // The next pass reads the claims afresh, in a session of its own, and
  // like every claims session it is archived from the start.
  const second = await gardenerPass(rigged, false);
  assert(second !== first);
  const sessions = () => host.listSessions();
  assertEquals(sessions().find((s) => s.id === first)!.archived, true);
  assertEquals(sessions().find((s) => s.id === second)!.archived, true);
  // Its run on the Claims page links it, so the human can still find it.
  assertEquals(host.claims().runs[0].sessionId, second);

  // Brought back to read, then put away again: that stops the run.
  const opened = await run({
    kind: "archive",
    sessionId: second,
    archived: false,
  });
  assertEquals(opened.status, "succeeded", JSON.stringify(opened));
  const archived = await run({
    kind: "archive",
    sessionId: second,
    archived: true,
  });
  assertEquals(archived.status, "succeeded", JSON.stringify(archived));
  await host.claimsEngine.settled();
  assertEquals(host.claims().runs[0].state, "stopped");
  assert(driver.calls.some((c) => c.method === "cancel" && c.id === second));
  assert(sessions().find((s) => s.id === second)!.status !== "working");
  await host.stop();
});

// Review of gardener-session (nit): a gardener pass archives every claims
// session in view, not only the last gardener's, so an extractor's session
// the human unarchived to read is put away under them by the next pass.
Deno.test({
  name:
    "review: a new gardener pass leaves a claims session the human unarchived",
  fn: async () => {
    const rigged = await rig(true, { maxGardenerRunsPerDay: 4 });
    const { host, driver, run, start } = rigged;
    await start("Never force push here.");
    await run({ kind: "claims-run", run: "extract" });
    const extractor = driver.calls.findLast((c) =>
      c.method === "startSession"
    )!.id;
    driver.emit(extractor, claudeEvents.result(JSON.stringify({ steers: [] })));
    await host.claimsEngine.settled();
    const opened = await run({
      kind: "archive",
      sessionId: extractor,
      archived: false,
    });
    assertEquals(opened.status, "succeeded");
    await gardenerPass(rigged);
    assertEquals(
      host.listSessions().find((s) => s.id === extractor)!.archived,
      false,
    );
    await host.stop();
  },
});

Deno.test("a claims session left in view is archived when helm starts", async () => {
  const rigged = await rig(true, { maxGardenerRunsPerDay: 4 });
  const { host, driver, store, run } = rigged;
  const id = await gardenerPass(rigged);
  driver.emit(id, claudeEvents.result(JSON.stringify({})));
  await host.claimsEngine.settled();
  // As a helm from before every pass was archived left it: in view, idle.
  await run({ kind: "archive", sessionId: id, archived: false });
  const human = await rigged.start("Keep it short.");
  await host.stop();
  assertEquals(store.session(id)!.archived, false);

  const next = new AgentHost({
    store,
    drivers: [new FakeDriver()],
    config: {
      profiles: ["~/.claude"],
      defaultProfile: "~/.claude",
      defaultMode: "auto",
      defaultSandbox: true,
      idleReleaseMinutes: 0,
      dataDir,
      resumeInterrupted: false,
      claims: { agents: false },
    },
    resolveRepo: (dir) => ({ repoRoot: dir, externalGitDir: "/repo/.git" }),
  });
  await next.start();
  assertEquals(store.session(id)!.archived, true);
  // The human's own sessions stay where they were.
  assertEquals(store.session(human)!.archived, false);
  await next.stop();
});

Deno.test("a stop that races the gardener's release still succeeds once the run is stopped", async () => {
  const rigged = await rig(true, { maxGardenerRunsPerDay: 4 });
  const { host, driver, run } = rigged;
  // The process is already going away: cancelling it fails, or throws.
  const failing = [
    () =>
      Promise.resolve({
        status: "failed" as const,
        error: { code: "gone", message: "already closing", retryable: false },
      }),
    () => Promise.reject(new Error("already closing")),
  ];
  for (const [n, cancel] of failing.entries()) {
    const id = await gardenerPass(rigged, n === 0);
    driver.cancel = cancel;
    const stopped = await run(
      n === 0
        ? { kind: "interrupt", sessionId: id }
        : { kind: "archive", sessionId: id, archived: true },
    );
    assertEquals(stopped.status, "succeeded", JSON.stringify(stopped));
    await host.claimsEngine.settled();
    assertEquals(host.claims().runs[0].state, "stopped");
  }
  await host.stop();
});
