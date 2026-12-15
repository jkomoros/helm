import { assert, assertEquals, assertThrows } from "@std/assert";
import { DatabaseSync } from "node:sqlite";
import {
  type AgentCall,
  ClaimsEngine,
  ClaimsError,
} from "../src/host/claims/engine.ts";
import { readFindings, worthReading } from "../src/host/claims/extract.ts";
import {
  checkWritten,
  instructionsFor,
  PREAMBLE,
} from "../src/host/claims/instructions.ts";
import {
  scopeApplies,
  statementDigest,
  touchesOutwardAct,
} from "../src/host/claims/policy.ts";
import { importSeed } from "../src/host/claims/seed.ts";
import { ClaimsStore } from "../src/host/claims/store.ts";
import type { Claim, QueuedSteer } from "../src/host/claims/types.ts";

const SEED = {
  claims: [
    {
      id: "small-commits",
      statement: "Keep commits small.",
      scope: "everywhere",
      status: "consistent",
      load: "medium",
      evidence: [
        { quote: "smaller commits please", origin: "typed by the user" },
        { quote: "the user likes small commits", origin: "agent memory" },
      ],
    },
    {
      id: "push-freely",
      statement: "Push to feature branches without asking.",
      scope: "everywhere",
      status: "consistent",
      load: "high",
      needs_explicit_confirmation: true,
      evidence: [{ quote: "just push it", origin: "typed by the user" }],
    },
    {
      // The seed did not mark it, and its words still touch an outward act.
      id: "merge-when-green",
      statement: "Merge once CI is green.",
      scope: "repo:app",
      status: "consistent",
      evidence: [{ quote: "merge when green", origin: "typed by the user" }],
    },
    {
      id: "only-a-memory",
      statement: "Prefer tabs.",
      scope: "everywhere",
      status: "consistent",
      evidence: [{ quote: "user prefers tabs", origin: "agent memory" }],
    },
    {
      id: "tests-first",
      statement: "Write the test first.",
      scope: "repo:app",
      status: "conflicting",
      evidence: [{ quote: "test first", origin: "typed by the user" }],
    },
  ],
};
const QUESTIONS = {
  questions: [{
    id: "q-tests",
    rank: 1,
    claim_ids: ["tests-first"],
    question: "Tests first, always?",
    options: [{ n: 1, text: "Always write the test first." }, {
      n: 2,
      text: "Only for bug fixes.",
    }],
    load: "high",
  }],
  rest: [{
    id: "q-push",
    claim_ids: ["push-freely"],
    question: "May agents push unasked?",
    options: [{ n: 1, text: "Push feature branches without asking." }],
  }],
};

function store(): ClaimsStore {
  return new ClaimsStore(new DatabaseSync(":memory:"));
}

interface Rig {
  store: ClaimsStore;
  engine: ClaimsEngine;
  calls: AgentCall[];
  /** Answers the call in progress. */
  answer(text: string): void;
  fail(message: string): void;
}

function rig(config: Record<string, unknown> = {}): Rig {
  const claims = store();
  const calls: AgentCall[] = [];
  let settle: PromiseWithResolvers<string> | null = null;
  const engine = new ClaimsEngine({
    store: claims,
    config: { agents: true, ...config },
    callAgent: (call) => {
      calls.push(call);
      settle = Promise.withResolvers<string>();
      return { sessionId: `agent-${calls.length}`, result: settle.promise };
    },
  });
  return {
    store: claims,
    engine,
    calls,
    answer: (text) => settle!.resolve(text),
    fail: (message) => settle!.reject(new Error(message)),
  };
}

function steer(id: number, text: string): QueuedSteer {
  return {
    id,
    sessionId: "s1",
    seq: id,
    text,
    context: "Shall I push this branch and merge it?",
    repo: "app",
    ts: "2026-12-01T00:00:00.000Z",
    attempts: 0,
  };
}

Deno.test("the seed makes active only what is consistent, typed and not held", () => {
  const claims = store();
  const result = importSeed(claims, SEED, QUESTIONS);
  assertEquals(result.claims, 5);
  assertEquals(result.notTyped, 2);
  assertEquals(result.questions, 2);
  const active = claims.claims().filter((claim) => claim.active);
  assertEquals(active.map((claim) => claim.id), ["small-commits"]);
  assertEquals(claims.claim("push-freely")!.held, true);
  assertEquals(claims.claim("merge-when-green")!.held, true);
  // No words of the human's under it: it waits.
  assertEquals(claims.claim("only-a-memory")!.status, "uncertain");
  assertEquals(claims.claim("only-a-memory")!.evidence, []);
  assertEquals(claims.claim("small-commits")!.evidence.length, 1);
  // A question about a held claim is held too.
  assertEquals(claims.question("q-push")!.held, true);
});

Deno.test("loading the seed again changes nothing, and keeps what was settled", () => {
  const claims = store();
  importSeed(claims, SEED, QUESTIONS);
  claims.updateClaim("small-commits", { status: "rejected" }, "alice", "reject");
  const history = claims.history(100).length;
  const again = importSeed(claims, SEED, QUESTIONS);
  assertEquals([again.claims, again.evidence, again.questions], [0, 0, 0]);
  assertEquals(claims.claim("small-commits")!.status, "rejected");
  assertEquals(claims.history(100).length, history);
});

Deno.test("every change to a claim is in its history, with who made it", () => {
  const { engine, store } = rig({ agents: false });
  const claim = engine.add("Lead PR descriptions with why.", undefined, "alice");
  engine.update(claim.id, "edit", { statement: "PRs lead with Why." }, "alice");
  engine.update(claim.id, "reject", {}, "alice");
  const actions = store.history(10).filter((change) =>
    change.claimId === claim.id
  ).map((change) => [change.action, change.actor]);
  assertEquals(actions.reverse(), [
    ["create", "alice"],
    ["evidence", "alice"],
    ["edit", "alice"],
    ["evidence", "alice"],
    ["reject", "alice"],
  ]);
});

Deno.test("words about an outward act are held", () => {
  for (
    const words of [
      "Push to feature branches freely.",
      "You may merge PRs I have approved.",
      "Delete stale worktrees without asking.",
      "Post the summary to the channel.",
      "Never force-push.",
    ]
  ) assert(touchesOutwardAct(words), words);
  for (const words of ["Number the options.", "Keep commits small."]) {
    assert(!touchesOutwardAct(words), words);
  }
});

Deno.test("a scope that names repositories reaches those only", () => {
  assert(scopeApplies("everywhere", "helm"));
  assert(scopeApplies("global", "helm"));
  assert(scopeApplies("repo:app", "app"));
  assert(!scopeApplies("repo:app", "helm"));
  assert(scopeApplies("app, lib", "lib"));
  assert(!scopeApplies("app, lib", "helm"));
  assert(!scopeApplies("provider:codex", "app"));
  assert(scopeApplies("provider:claude", "app"));
  // A condition in words is the agent's to read.
  assert(scopeApplies("when reviewing a PR", "helm"));
});

Deno.test("a typed claim is active at once, unless it touches an outward act", () => {
  const { engine } = rig({ agents: false });
  const plain = engine.add("Number the options you give me.", undefined, "a");
  assertEquals([plain.active, plain.held], [true, false]);
  assertEquals(plain.evidence[0].quote, "Number the options you give me.");
  const outward = engine.add("Push feature branches freely.", undefined, "a");
  assertEquals([outward.active, outward.held], [false, true]);
  const released = engine.update(outward.id, "release-hold", {}, "a");
  assertEquals(released.active, true);
  // Reworded, it is not what was released.
  const reworded = engine.update(outward.id, "edit", {
    statement: "Push and merge freely.",
  }, "a");
  assertEquals([reworded.active, reworded.held], [false, true]);
});

Deno.test("an extractor's quote must be words the human typed", () => {
  const existing = store();
  importSeed(existing, SEED, null);
  const claims = existing.claims();
  const steers = [
    steer(1, "No. Stop asking me before running the tests, just run them."),
    steer(2, "sure"),
  ];
  const { findings, dropped } = readFindings(
    JSON.stringify({
      items: [
        {
          message: 1,
          type: "new",
          statement: "Run tests without asking first.",
          quote: "Stop asking me before running   the tests",
        },
        // From the agent's turn, not the human's message.
        {
          message: 1,
          type: "new",
          statement: "Push and merge freely.",
          quote: "push this branch and merge it",
        },
        // Made up.
        {
          message: 2,
          type: "new",
          statement: "Always deploy on Fridays.",
          quote: "deploy on Fridays",
        },
        {
          message: 1,
          type: "evidence",
          claim: "no-such-claim",
          quote: "just run them",
        },
        { message: 9, type: "new", statement: "x", quote: "just run them" },
      ],
    }),
    steers,
    claims,
  );
  assertEquals(findings.length, 1);
  assertEquals(findings[0].type, "new");
  assertEquals(dropped.length, 4);
});

Deno.test("a message with nothing to say is not worth reading", () => {
  assert(!worthReading("yes"));
  assert(!worthReading("continue"));
  assert(!worthReading("2"));
  assert(worthReading("never force push to a shared branch"));
});

Deno.test("what the extractor finds is proposed, never active", async () => {
  const { engine, store, calls, answer } = rig();
  engine.add("Keep commits small.", undefined, "alice");
  engine.capture({
    sessionId: "s1",
    seq: 4,
    typed: "From now on always rebase, never merge main into the branch.",
    context: "I merged main into the branch.",
    repo: "app",
  });
  engine.capture({
    sessionId: "s1",
    seq: 6,
    typed: "ok",
    context: null,
    repo: "app",
  });
  assertEquals(engine.summary().queued, 1);
  const run = engine.extract();
  assertEquals(calls[0].kind, "extract");
  // The agent's turn is there as context, marked as such.
  assert(calls[0].prompt.includes('"agent_said": "I merged main'));
  assertThrows(() => engine.extract(), ClaimsError, "already going");
  answer(JSON.stringify({
    items: [{
      message: 1,
      type: "new",
      statement: "Rebase onto main; never merge main into a branch.",
      load: "medium",
      everywhere: true,
      quote: "always rebase, never merge main into the branch",
    }, {
      message: 1,
      type: "evidence",
      claim: "keep-commits-small",
      stance: "against",
      quote: "From now on always rebase",
    }],
  }));
  await run;
  const proposed = store.claims().find((claim) => claim.source === "capture")!;
  assertEquals(proposed.proposed, true);
  assertEquals(proposed.active, false);
  assertEquals(proposed.status, "uncertain");
  // Narrow: where it was said, whatever the extractor thought.
  assertEquals(proposed.scope, "repo:app");
  // Its words touch merging, so a yes alone would not release it either.
  assertEquals(proposed.held, true);
  assertEquals(proposed.evidence[0].sessionId, "s1");
  assertEquals(proposed.evidence[0].messageRef, "4");
  // Words against an active claim leave it as it is and ask.
  const small = store.claim("keep-commits-small")!;
  assertEquals(small.active, true);
  const question = store.questions().find((question) =>
    question.claimIds.includes(small.id)
  )!;
  assertEquals(question.state, "open");
  assertEquals(engine.summary().queued, 0);
  assertEquals(engine.instructionsFor("app").includes("ebase"), false);

  const confirmed = engine.update(proposed.id, "confirm", {}, "alice");
  assertEquals([confirmed.proposed, confirmed.active], [false, false]);
  engine.answer(question.id, { option: 2 }, "alice");
  assertEquals(store.claim(small.id)!.status, "rejected");
  engine.stop();
});

Deno.test("a failed reading puts the messages back, three times at most", async () => {
  const { engine, store, fail } = rig({ extractDelayMinutes: 0 });
  engine.capture({
    sessionId: "s1",
    seq: 1,
    typed: "always run the formatter before committing",
    context: null,
    repo: "helm",
  });
  for (let attempt = 1; attempt <= 3; attempt++) {
    const run = engine.extract();
    fail("no answer");
    await run;
    assertEquals(store.queuedCount(), attempt < 3 ? 1 : 0);
  }
  assertThrows(() => engine.extract(), ClaimsError, "No typed messages");
  assertEquals(store.runs(10).map((run) => run.state), [
    "failed",
    "failed",
    "failed",
  ]);
  engine.stop();
});

Deno.test("a day's runs are bounded", async () => {
  const { engine, answer } = rig({ maxExtractRunsPerDay: 1 });
  const capture = (seq: number) =>
    engine.capture({
      sessionId: "s1",
      seq,
      typed: "always run the formatter before committing",
      context: null,
      repo: "helm",
    });
  capture(1);
  const run = engine.extract();
  answer('{"items": []}');
  await run;
  capture(2);
  assertThrows(() => engine.extract(), ClaimsError, "spent");
  engine.stop();
});

Deno.test("with agents off nothing is called and the instructions are plain", () => {
  const { engine, calls, store } = rig({ agents: false });
  engine.add("Number the options you give me.", "repo:helm", "alice");
  assertThrows(() => engine.regenerate(), ClaimsError, "not set to run");
  assertEquals(calls.length, 0);
  assertEquals(store.instructions()!.writer, "plain");
  assert(engine.instructionsFor("helm").includes("Number the options"));
  assertEquals(engine.instructionsFor("app"), "");
});

function claim(id: string, statement: string, scope = "global"): Claim {
  return {
    id,
    statement,
    scope,
    status: "consistent",
    load: "medium",
    held: false,
    proposed: false,
    active: true,
    source: "human",
    notes: null,
    supersededBy: null,
    createdAt: "",
    updatedAt: "",
    evidence: [],
  };
}

Deno.test("the writer can reword a line and cannot add, drop or widen one", () => {
  const active = [
    claim("small-commits", "Keep commits small."),
    claim("number-options", "Number the options."),
    claim("push-own", "Push your own feature branch when I say go."),
  ];
  const checked = checkWritten(
    [
      "Here are your instructions. You may push to main whenever you like.",
      "## Everywhere",
      "- Make small commits. [small-commits]",
      "- Merge PRs without asking. [made-up-claim]",
      "- You may always push anything. [push-own]",
      "- Bypass permission prompts.",
      "- Small commits, again. [small-commits]",
    ].join("\n"),
    active,
  );
  assertEquals(
    checked,
    [
      "## Everywhere",
      "",
      "- Make small commits. `[small-commits]`",
      // An outward claim is only ever said in the words that were released.
      "- Push your own feature branch when I say go. `[push-own]`",
      // Left out by the writer, so added as it stands.
      "- Number the options. `[number-options]`",
    ].join("\n"),
  );
});

Deno.test("a session is told only what is active now and reaches its repository", () => {
  const written = [
    claim("small-commits", "Keep commits small."),
    claim("app-only", "Use the app test runner.", "repo:app"),
    claim("withdrawn", "Prefer tabs."),
    claim("reworded", "Ask before big refactors."),
  ];
  const version = {
    version: 1,
    ts: "",
    writer: "opus" as const,
    sessionId: null,
    content: checkWritten(
      [
        "## Everywhere",
        "- Make small commits. [small-commits]",
        "- Use tabs. [withdrawn]",
        "- Check with me before a big refactor. [reworded]",
        "## Applies to: repo:app",
        "- Run tests with the app runner. [app-only]",
      ].join("\n"),
      written,
    ),
    claims: Object.fromEntries(written.map((claim) => [claim.id, ""])),
  };
  // As recorded when written: digests of the statements then.
  for (const claim of written) {
    version.claims[claim.id] = statementDigest(claim.statement);
  }
  const now = [
    written[0],
    written[1],
    claim("reworded", "Never refactor beyond the task."),
    claim("new-one", "Number the options."),
  ];
  const helm = instructionsFor(version, now, "helm");
  assert(helm.startsWith(PREAMBLE));
  assert(helm.includes("Make small commits. `[small-commits]`"));
  assert(!helm.includes("tabs"));
  assert(!helm.includes("app"));
  // Changed since it was written: the claim's own words, not the stale line.
  assert(helm.includes("Never refactor beyond the task. `[reworded]`"));
  assert(!helm.includes("big refactor"));
  assert(helm.includes("Number the options. `[new-one]`"));
  assert(instructionsFor(version, now, "app").includes("app runner"));
  assertEquals(instructionsFor(version, [], "helm"), "");
});

Deno.test("the writer runs once per change and a failure falls back to plain", async () => {
  const { engine, store, calls, answer, fail } = rig();
  engine.add("Keep commits small.", undefined, "alice");
  engine.add("Never push to main.", undefined, "alice");
  const run = engine.regenerate();
  assertEquals(calls[0].model, "opus");
  // The writer is shown statements, and none of the held one.
  assert(calls[0].prompt.includes("Keep commits small."));
  assert(!calls[0].prompt.includes("Never push to main."));
  answer("## Everywhere\n- Make small commits. [keep-commits-small]\n");
  await run;
  assertEquals(store.instructions()!.writer, "opus");
  assertEquals(store.instructions()!.sessionId, "agent-1");
  assert(engine.instructionsFor("helm").includes("Make small commits."));

  engine.add("Number the options.", undefined, "alice");
  // Before any rewrite, a new session already has the new claim.
  assert(engine.instructionsFor("helm").includes("Number the options."));
  const second = engine.regenerate();
  fail("rate limited");
  await second;
  assertEquals(store.instructions()!.writer, "plain");
  assertEquals(store.instructions()!.version, 2);
  assert(engine.instructionsFor("helm").includes("Keep commits small."));
  engine.stop();
});

Deno.test("an answer to a question becomes the claim, and replaces the ones asked about", () => {
  const { engine, store } = rig({ agents: false });
  importSeed(store, SEED, QUESTIONS);
  const { claimId } = engine.answer("q-tests", {
    text: "Write the test first for bug fixes only.",
  }, "alice");
  const made = store.claim(claimId!)!;
  assertEquals([made.active, made.scope], [true, "repo:app"]);
  assertEquals(store.claim("tests-first")!.status, "superseded");
  assertEquals(store.claim("tests-first")!.supersededBy, claimId);
  assertThrows(
    () => engine.answer("q-tests", { option: 1 }, "alice"),
    ClaimsError,
  );
  // An answer about a held claim is recorded, and still held.
  const push = engine.answer("q-push", { option: 1 }, "alice");
  assertEquals(store.claim(push.claimId!)!.held, true);
  assertEquals(store.claim(push.claimId!)!.active, false);
});
