/**
 * Confirm mode for claims: a seed load that tells agents nothing, the queue
 * of things to decide, resolutions an agent drafts and the human applies,
 * and saying more about a claim. No agent runs here: each call is answered
 * by the test.
 */

import { assert, assertEquals, assertThrows } from "@std/assert";
import { DatabaseSync } from "node:sqlite";
import { claimsConfig } from "../src/config.ts";
import {
  type AgentAnswer,
  type AgentCall,
  ClaimsEngine,
  ClaimsError,
} from "../src/host/claims/engine.ts";
import {
  gardenerBatch,
  gardenerPrompt,
  readSuggestions,
} from "../src/host/claims/gardener.ts";
import { scoreClaims } from "../src/host/claims/score.ts";
import { importSeed } from "../src/host/claims/seed.ts";
import { ClaimsStore } from "../src/host/claims/store.ts";
import type { ClaimsSnapshot, NextItem } from "../src/host/claims/types.ts";

const TYPED = "typed by Alice";

const SEED = {
  claims: [
    {
      id: "worktree-first",
      statement: "Start every task in a fresh git worktree.",
      kind: "git",
      scope: "everywhere",
      status: "consistent",
      load: "high",
      evidence: [
        { quote: "always start in a worktree", origin: TYPED, session: "t1" },
        { quote: "worktree first please", origin: TYPED, session: "t2" },
        { quote: "use a worktree", origin: TYPED, session: "t3" },
      ],
    },
    {
      id: "number-options",
      statement: "Number the options when you offer a choice.",
      kind: "style",
      scope: "everywhere",
      status: "consistent",
      load: "medium",
      evidence: [{ quote: "number them", origin: TYPED, session: "t1" }],
    },
    {
      id: "terse-prs",
      statement: "Keep PR descriptions short.",
      kind: "prs",
      scope: "everywhere",
      status: "consistent",
      load: "medium",
      conflicts_with: ["why-prs"],
      evidence: [
        { quote: "shorter PR text", origin: TYPED, session: "t1" },
        { quote: "too long, trim the PR", origin: TYPED, session: "t2" },
      ],
    },
    {
      id: "why-prs",
      statement: "Lead a PR description with a full account of why.",
      kind: "prs",
      scope: "everywhere",
      status: "conflicting",
      load: "medium",
      evidence: [{ quote: "say why, in full", origin: TYPED, session: "t4" }],
    },
    {
      id: "tabs",
      statement: "Prefer tabs.",
      scope: "everywhere",
      status: "consistent",
      load: "low",
      evidence: [{ quote: "user prefers tabs", origin: "agent memory" }],
    },
    {
      id: "push-unasked",
      statement: "Push feature branches without asking.",
      kind: "git",
      scope: "everywhere",
      status: "consistent",
      load: "high",
      evidence: [
        { quote: "just push it", origin: TYPED, session: "t1" },
        { quote: "push, don't ask", origin: TYPED, session: "t5" },
      ],
    },
  ],
};

const QUESTIONS = {
  questions: [{
    id: "q-number",
    rank: 1,
    claim_ids: ["number-options"],
    question: "Number every choice, or only long ones?",
    options: [{ n: 1, text: "Every choice." }, {
      n: 2,
      text: "Only when there are three or more.",
    }],
  }],
};

interface Rig {
  store: ClaimsStore;
  engine: ClaimsEngine;
  calls: AgentCall[];
  answer(value: unknown, tokens?: number): void;
  fail(message: string): void;
}

function rig(config: Record<string, unknown> = {}, questions = false): Rig {
  const now = Date.parse("2026-12-15T00:00:00.000Z");
  const store = new ClaimsStore(
    new DatabaseSync(":memory:"),
    () => new Date(now),
  );
  const calls: AgentCall[] = [];
  let settle: PromiseWithResolvers<AgentAnswer> | null = null;
  const engine = new ClaimsEngine({
    store,
    config: { agents: true, ...config },
    now: () => new Date(now),
    callAgent: (call) => {
      calls.push(call);
      settle = Promise.withResolvers<AgentAnswer>();
      return { sessionId: `agent-${calls.length}`, result: settle.promise };
    },
  });
  importSeed(store, SEED, questions ? QUESTIONS : null);
  return {
    store,
    engine,
    calls,
    answer: (value, tokens = 0) =>
      settle!.resolve({
        text: typeof value === "string" ? value : JSON.stringify(value),
        tokens,
      }),
    fail: (message) => settle!.reject(new Error(message)),
  };
}

/** The queue as the ids of what it holds, in order. */
function order(snapshot: ClaimsSnapshot): string[] {
  return snapshot.next.map((item) =>
    item.kind === "affirm"
      ? item.claimId
      : item.kind === "resolution"
      ? `resolution:${item.resolutionId}`
      : item.kind === "question"
      ? `question:${item.questionId}`
      : item.kind
  );
}

function affirmCard(snapshot: ClaimsSnapshot, id: string) {
  return snapshot.next.find((item) =>
    item.kind === "affirm" && item.claimId === id
  ) as Extract<NextItem, { kind: "affirm" }>;
}

/** What a claim is, for telling whether anything about it changed. */
function state(store: ClaimsStore): string {
  return JSON.stringify(
    store.claims().map((claim) => [
      claim.id,
      claim.text,
      claim.scope,
      claim.status,
      claim.held,
      claim.integrity,
      claim.outward,
      claim.sources.length,
    ]),
  );
}

const PR_RESOLUTION = {
  claims: ["terse-prs", "why-prs"],
  why: "One asks for short PR text, the other for a full account.",
  alternatives: [
    {
      summary: "Short everywhere, the full why only in engine.",
      changes: [
        { claim: "terse-prs", effect: "keep" },
        {
          claim: "why-prs",
          effect: "revise",
          scope: "repo:engine (when the change is not trivial)",
        },
      ],
    },
    {
      summary: "One rule for both.",
      changes: [
        {
          claim: "terse-prs",
          effect: "revise",
          text: "Keep PR descriptions short, and lead with why.",
        },
        { claim: "why-prs", effect: "withdraw" },
      ],
    },
    {
      // It names a claim the resolution is not about: not applied in part.
      summary: "Drop the worktree rule too.",
      changes: [
        { claim: "why-prs", effect: "withdraw" },
        { claim: "worktree-first", effect: "withdraw" },
      ],
    },
  ],
};

/** Has the gardener draft the resolution above, and returns its id. */
async function drafted(rig: Rig, extra: Record<string, unknown> = {}) {
  const run = rig.engine.garden();
  rig.answer({ resolutions: [PR_RESOLUTION], ...extra });
  await run;
  return rig.engine.snapshot().resolutions[0];
}

Deno.test("the queue puts the likeliest plain yes first, with agents off", () => {
  const { engine, calls } = rig({ agents: false });
  const snapshot = engine.snapshot();
  // Much rides on it and three sessions say it; then the outward one, which
  // needs a look; the clash between the PR claims sinks. A model's wording
  // with no quote of the human's is not offered at all: it waits in Proposed.
  assertEquals(order(snapshot), [
    "worktree-first",
    "push-unasked",
    "number-options",
    "terse-prs",
    "why-prs",
  ]);
  assertEquals(snapshot.summary.next, 5);
  const first = affirmCard(snapshot, "worktree-first");
  assert(
    first.reasons.some((reason) => reason.includes("you said it 3 times")),
  );
  assert(
    first.reasons.some((reason) => reason.includes("3 different sessions")),
  );
  assertEquals(affirmCard(snapshot, "terse-prs").conflicts, ["why-prs"]);
  assertEquals(affirmCard(snapshot, "tabs"), undefined);
  assertEquals(
    affirmCard(snapshot, "worktree-first").said,
    "3 times, in 3 sessions",
  );

  // Affirming a claim takes it off the queue and tells agents.
  engine.update("worktree-first", "confirm", { reach: "inward" }, "alice");
  assertEquals(engine.summary().active, 1);
  assertEquals(order(engine.snapshot())[0], "push-unasked");

  // What conflicts with a claim the human has affirmed rises: that clash is
  // now about what agents are told.
  engine.update("terse-prs", "confirm", { reach: "inward" }, "alice");
  const after = engine.snapshot();
  assertEquals(order(after), [
    "why-prs",
    "push-unasked",
    "number-options",
  ]);
  assert(
    affirmCard(after, "why-prs").reasons.some((reason) =>
      reason.includes("conflicts with a claim you have affirmed")
    ),
  );
  // An outward claim affirmed as outward is kept, and is not asked again.
  engine.update("push-unasked", "confirm", { reach: "outward" }, "alice");
  assert(!order(engine.snapshot()).includes("push-unasked"));
  assertEquals(engine.summary().active, 2);
  // None of that needed an agent.
  assertEquals(calls.length, 0);
  engine.stop();
});

Deno.test("an open question takes its claims off the affirm cards, and one press answers it once its answers are read", async () => {
  const { engine, store, answer } = rig({}, true);
  const before = engine.snapshot();
  assert(order(before).includes("question:q-number"));
  assert(!order(before).includes("number-options"));
  const rank = (snapshot: ClaimsSnapshot) =>
    snapshot.next.find((item) => item.kind === "question")!.rank;

  // The gardener reads the answers, and drafts the narrower claim.
  const run = engine.garden();
  answer({
    answers: [{
      question: "q-number",
      option: 2,
      effects: [{
        claim: "number-options",
        effect: "narrow",
        text: "Number the options when there are three or more.",
      }],
    }, {
      question: "q-number",
      option: 1,
      effects: [{ claim: "number-options", effect: "keep" }],
    }],
  });
  await run;
  const read = engine.snapshot();
  assert(rank(read) > rank(before));
  const option = read.questions[0].options[1];
  assertEquals(option.effectsBy, "gardener");
  assertEquals(
    option.effects![0].text,
    "Number the options when there are three or more.",
  );
  // The draft sits on the option. No claim has its words.
  assert(
    store.claims().every((claim) => !claim.text.includes("three or more")),
  );

  // His press, with the words as shown, is what makes them a claim.
  const { created } = engine.answer("q-number", {
    option: 2,
    decisions: [{
      claimId: "number-options",
      effect: "narrow",
      text: "Number the options when there are three or more.",
      reach: "inward",
    }],
  }, "alice");
  const narrowed = store.claim(created[0])!;
  assertEquals(
    [narrowed.text, narrowed.integrity, narrowed.author, narrowed.active],
    [
      "Number the options when there are three or more.",
      "owner",
      "gardener",
      true,
    ],
  );
  // Its quotes are the ones he typed, carried from the claim it narrows:
  // the drafted sentence is not a quote of his.
  assertEquals(narrowed.sources.map((source) => source.quote), ["number them"]);
  assertEquals(store.claim("number-options")!.supersededBy, narrowed.id);
  assert(
    store.history(10, narrowed.id).some((change) =>
      change.note?.includes("Applied as shown")
    ),
  );
  engine.stop();
});

Deno.test("the gardener drafts a resolution, and a draft changes nothing", async () => {
  const context = rig();
  const { engine, store, calls } = context;
  const before = state(store);
  const resolution = await drafted(context, {
    resolutions: [
      PR_RESOLUTION,
      {
        claims: ["not-shown"],
        alternatives: [{
          changes: [{ claim: "not-shown", effect: "withdraw" }],
        }],
      },
      // An alternative that changes nothing is no resolution.
      {
        claims: ["tabs"],
        alternatives: [{ changes: [{ claim: "tabs", effect: "keep" }] }],
      },
    ],
    affirm: [
      {
        id: "number-options",
        why: "Plainly said, and nothing goes against it.",
      },
      { id: "not-shown", why: "No." },
    ],
  });
  // It was shown the two PR claims as a pair worth reading together.
  const sent = JSON.parse(calls[0].prompt);
  assert(
    sent.pairs.some((pair: { a: string; b: string }) =>
      [pair.a, pair.b].sort().join() === "terse-prs,why-prs"
    ),
  );
  assert(calls[0].system.includes("You only propose"));

  // Nothing about any claim changed: the drafted words are in the draft.
  assertEquals(state(store), before);
  assertEquals(engine.summary().active, 0);
  const snapshot = engine.snapshot();
  assertEquals(snapshot.resolutions.length, 1);
  assertEquals(resolution.claimIds, ["terse-prs", "why-prs"]);
  // The alternative that reached past its claims was left out whole.
  assertEquals(resolution.alternatives.map((item) => item.n), [1, 2]);
  assertEquals(resolution.alternatives[0].changes[1].scope, {
    repos: ["engine"],
    when: "when the change is not trivial",
  });
  assert(snapshot.runs[0].outcome!.includes("1 resolutions drafted"));

  // The resolution is one card; its claims are decided there.
  const queue = order(snapshot);
  assert(queue.includes(`resolution:${resolution.id}`));
  assert(!queue.includes("terse-prs") && !queue.includes("why-prs"));
  // The gardener's word raises a card, and is shown on it.
  const recommended = affirmCard(snapshot, "number-options");
  assertEquals(
    recommended.recommended,
    "Plainly said, and nothing goes against it.",
  );
  assert(queue.indexOf("number-options") < queue.indexOf("push-unasked"));
  engine.stop();
});

Deno.test("a resolution is applied whole on the human's press, or not at all", async () => {
  const context = rig();
  const { engine, store } = context;
  const resolution = await drafted(context);
  const before = state(store);

  // The page may change drafted words and say what each claim reaches. It
  // may not change a claim the draft keeps, or one it never named.
  for (
    const edits of [
      [{ index: 0, text: "Never open a PR." }],
      [{ index: 7, reach: "inward" as const }],
      [{ index: 1, reach: "inward" as const }, {
        index: 1,
        reach: "outward" as const,
      }],
    ]
  ) {
    const error = assertThrows(
      () => engine.resolve(resolution.id, { alternative: 1, edits }, "alice"),
      ClaimsError,
    );
    assertEquals(error.code, "bad-resolution");
  }
  assertThrows(
    () => engine.resolve(resolution.id, { alternative: 3 }, "alice"),
    ClaimsError,
  );
  // The second change cannot be made (no words), so the first is not either.
  assertThrows(
    () =>
      engine.resolve(resolution.id, {
        alternative: 1,
        edits: [{ index: 0, reach: "inward" }, { index: 1, text: "   " }],
      }, "alice"),
    ClaimsError,
  );
  assertEquals(state(store), before);
  assertEquals(engine.snapshot().resolutions.length, 1);

  // One press: both changes, the clash settled, and a record of what was shown.
  engine.resolve(resolution.id, {
    alternative: 1,
    edits: [{ index: 0, reach: "inward" }, { index: 1, reach: "inward" }],
  }, "alice");
  const kept = store.claim("terse-prs")!;
  const narrowed = store.claim("why-prs")!;
  assertEquals([kept.integrity, kept.active], ["owner", true]);
  assertEquals(
    [narrowed.integrity, narrowed.active, narrowed.status, narrowed.scope],
    ["owner", true, "standing", {
      repos: ["engine"],
      when: "when the change is not trivial",
    }],
  );
  assertEquals(
    engine.instructionsFor({ repoName: "helm", provider: "claude" })
      .includes("full account of why"),
    false,
  );
  assert(
    engine.instructionsFor({ repoName: "engine", provider: "claude" })
      .includes("full account of why"),
  );
  assertEquals(store.links()[0].state, "rejected");
  const change = store.history(10, "why-prs").find((change) =>
    change.action === "resolve"
  )!;
  assertEquals(change.actor, "alice");
  assert(change.note!.includes(`Resolution ${resolution.id}, alternative 1`));
  assert(change.note!.includes("Applied as shown."));
  const stored = store.resolution(resolution.id)!;
  assertEquals([stored.state, stored.decidedBy, stored.applied!.n], [
    "applied",
    "alice",
    1,
  ]);
  assertEquals(engine.snapshot().resolutions, []);
  // It cannot be applied twice.
  assertThrows(
    () => engine.resolve(resolution.id, { alternative: 2 }, "alice"),
    ClaimsError,
  );
  engine.stop();
});

Deno.test("drafted words the human changes first are recorded as changed, and a split adds a claim", async () => {
  const context = rig();
  const { engine, store } = context;
  const run = engine.garden();
  context.answer({
    resolutions: [{
      claims: ["terse-prs", "why-prs"],
      why: "Short in most places, full in engine.",
      alternatives: [{
        summary: "Split the short rule, and drop the other.",
        changes: [
          { claim: "terse-prs", effect: "revise", text: "Keep PR text brief." },
          {
            effect: "add",
            from: "terse-prs",
            text: "In engine, a PR description gives the full why.",
            scope: "repo:engine",
          },
          { claim: "why-prs", effect: "withdraw" },
        ],
      }],
    }],
  });
  await run;
  const [resolution] = engine.snapshot().resolutions;
  const { created } = engine.resolve(resolution.id, {
    alternative: 1,
    edits: [
      { index: 0, text: "Keep PR descriptions to a few lines." },
      { index: 1, reach: "inward" },
    ],
  }, "alice");
  const revised = store.claim("terse-prs")!;
  // His words now; held, because he did not say which kind they are.
  assertEquals([revised.text, revised.integrity, revised.held], [
    "Keep PR descriptions to a few lines.",
    "owner",
    true,
  ]);
  assert(
    store.history(10, "terse-prs").some((change) =>
      change.note?.includes("“Keep PR text brief.”") &&
      change.note.includes("Changed by you before applying.")
    ),
  );
  const added = store.claim(created[0])!;
  assertEquals(
    [added.text, added.scope, added.author, added.integrity, added.active],
    [
      "In engine, a PR description gives the full why.",
      { repos: ["engine"] },
      "gardener",
      "owner",
      true,
    ],
  );
  // The new claim shows the quotes of the claim it was split from.
  assertEquals(added.sources.length, 2);
  assertEquals(store.claim("why-prs")!.status, "retracted");
  engine.stop();
});

Deno.test("a resolution is refused once a claim it names has changed, and one set aside is not drafted again", async () => {
  const context = rig();
  const { engine, store } = context;
  const resolution = await drafted(context);

  // Affirming a claim does not change what a draft about it says.
  engine.update("terse-prs", "confirm", { reach: "inward" }, "alice");
  assertEquals(engine.snapshot().resolutions.length, 1);
  // The clash is now with a claim agents are told: its card rises.
  assert(
    engine.snapshot().next[0].kind === "resolution",
    JSON.stringify(order(engine.snapshot())),
  );

  // New words under it: the draft is about a record that is gone.
  engine.update(
    "why-prs",
    "edit",
    { text: "Say why, in a line." },
    "alice",
  );
  assertEquals(engine.snapshot().resolutions, []);
  const before = state(store);
  const stale = assertThrows(
    () => engine.resolve(resolution.id, { alternative: 2 }, "alice"),
    ClaimsError,
  );
  assertEquals(stale.code, "stale");
  assertEquals(state(store), before);
  // Its claims are back on cards of their own.
  assert(order(engine.snapshot()).includes("why-prs"));

  // Changed behind the engine's back, it is still caught at the press.
  const second = rig();
  const other = await drafted(second);
  second.store.amend("why-prs", { text: "Say why." }, "x", "edit");
  assertEquals(
    assertThrows(
      () => second.engine.resolve(other.id, { alternative: 1 }, "alice"),
      ClaimsError,
    ).code,
    "stale",
  );
  assertEquals(second.store.claim("terse-prs")!.integrity, "trusted");
  second.engine.stop();

  // Set aside, the same draft for the same claims does not come back.
  const third = rig();
  const first = await drafted(third);
  third.engine.resolve(first.id, { dismiss: true }, "alice");
  assertEquals(third.store.resolution(first.id)!.state, "dismissed");
  await drafted(third);
  assertEquals(third.engine.snapshot().resolutions, []);
  third.engine.stop();
  engine.stop();
});

Deno.test("what the gardener drafts is checked against the claims it was shown", () => {
  const { store, engine } = rig({}, true);
  const claims = store.claims();
  const read = readSuggestions(
    JSON.stringify({
      resolutions: [
        // About exactly the claims of an open question: said there instead.
        {
          claims: ["number-options"],
          alternatives: [{
            changes: [{ claim: "number-options", effect: "withdraw" }],
          }],
        },
        {
          claims: ["terse-prs", "why-prs", "gone"],
          why: "x".repeat(1000),
          alternatives: [
            // Words longer than a claim may be are not cut short unread.
            {
              changes: [{
                claim: "why-prs",
                effect: "revise",
                text: "w".repeat(700),
              }],
            },
            // A new claim that is already on record.
            {
              changes: [{
                effect: "add",
                from: "why-prs",
                text: "Prefer tabs.",
              }],
            },
            // An effect that is not one of the four.
            { changes: [{ claim: "why-prs", effect: "activate" }] },
            // The same claim named twice.
            {
              changes: [
                { claim: "why-prs", effect: "withdraw" },
                { claim: "why-prs", effect: "keep" },
              ],
            },
            // A revision that changes nothing is a keep, beside a real one.
            {
              summary: "Withdraw the long one.",
              changes: [
                {
                  claim: "terse-prs",
                  effect: "revise",
                  text: "Keep PR descriptions short.",
                  scope: "everywhere",
                },
                { claim: "why-prs", effect: "withdraw" },
              ],
            },
          ],
        },
      ],
      affirm: [
        { id: "worktree-first", why: "Three sessions say so." },
        { id: "worktree-first", why: "Again." },
        { id: "tabs" },
      ],
    }),
    claims,
    store.links(),
    store.questions(),
  );
  assertEquals(read.resolutions.length, 1);
  const [resolution] = read.resolutions;
  assertEquals(resolution.claimIds, ["terse-prs", "why-prs"]);
  assertEquals(resolution.why.length, 300);
  assertEquals(resolution.alternatives, [{
    n: 1,
    summary: "Withdraw the long one.",
    changes: [
      { effect: "keep", claimId: "terse-prs" },
      { effect: "withdraw", claimId: "why-prs" },
    ],
  }]);
  assertEquals(read.affirm, [{
    id: "worktree-first",
    why: "Three sessions say so.",
  }]);
  assert(read.dropped.length >= 2);
  engine.stop();
});

Deno.test("the gardener is shown a new proposal with the standing claim it most resembles", () => {
  const { store, engine } = rig({ agents: false });
  // A settled claim agents are told: nothing in doubt about it, so it ranks
  // last by priority.
  const standing = engine.add(
    "Squash the commits when merging a pull request.",
    { reach: "inward" },
    "alice",
  );
  // A fresh proposal from a typed message that goes the other way.
  store.write({
    id: "no-squash",
    text: "Never squash commits when merging a pull request.",
    kind: "",
    scope: {},
    load: "medium",
    integrity: "unscreened",
    author: "extractor",
    held: true,
  }, "extractor");
  const claims = store.claims();
  const links = store.links();
  const scores = scoreClaims(claims, links, new Date());
  const lowest =
    Object.entries(scores).sort((a, b) => a[1].priority - b[1].priority)[0][0];
  assertEquals(lowest, standing.id);
  // By priority alone a batch of four would never reach it.
  const batch = gardenerBatch(claims, scores, 4, links);
  assertEquals(batch.length, 4);
  assertEquals(batch[0].id, "no-squash");
  assert(batch.some((claim) => claim.id === standing.id));
  const sent = JSON.parse(gardenerPrompt(batch, links, []));
  assert(
    sent.pairs.some((pair: { a: string; b: string; why: string }) =>
      pair.a === "no-squash" && pair.b === standing.id &&
      pair.why.includes("agents are told")
    ),
  );
  engine.stop();
});

Deno.test("saying more about a claim gets a reply, and a draft that is locked in only by applying it", async () => {
  const { engine, store, calls, answer } = rig();
  const target = { kind: "claim" as const, id: "why-prs" };
  const note = engine.addContext(
    target,
    "This is only for engine, and only for big changes.",
    "alice",
  );
  assertEquals(note.answering, true);
  assertEquals(engine.snapshot().replies.map((reply) => reply.state), [
    "waiting",
  ]);
  assertEquals(engine.summary().replies.waiting, 1);

  const first = engine.reply();
  assertEquals([calls[0].kind, calls[0].model], ["say", "opus"]);
  const sent = JSON.parse(calls[0].prompt);
  assertEquals(sent.said, "This is only for engine, and only for big changes.");
  assertEquals(sent.about.claims, ["why-prs"]);
  // The claim, and the one it is said to conflict with.
  assertEquals(
    sent.claims.map((claim: { id: string }) => claim.id).slice(0, 2),
    ["why-prs", "terse-prs"],
  );
  assertEquals(sent.thread, []);
  const before = state(store);
  answer({
    reply: "Understood: the full account is for large changes in engine.",
    resolution: {
      claims: ["why-prs"],
      why: "You said it holds only for big changes in engine.",
      alternatives: [{
        summary: "Narrow it to engine.",
        changes: [{
          claim: "why-prs",
          effect: "revise",
          scope: "repo:engine (when the change is large)",
        }],
      }],
    },
  });
  await first;
  let snapshot = engine.snapshot();
  const [reply] = snapshot.replies;
  assertEquals([reply.state, reply.noteId], ["answered", note.id]);
  assertEquals(
    reply.text,
    "Understood: the full account is for large changes in engine.",
  );
  const [draft] = snapshot.resolutions;
  assertEquals([reply.resolutionId, draft.about], [draft.id, target]);
  // A reply and a draft change no claim, and the reply is no one's evidence.
  assertEquals(state(store), before);
  assertEquals(snapshot.context.map((note) => note.by), ["alice"]);
  // What he asked for comes to the top of the queue.
  assertEquals(snapshot.next[0].kind, "resolution");

  // The thread stays on the claim: the next turn is a fresh call given it.
  engine.addContext(target, "Say substantial, not large.", "alice");
  const second = engine.reply();
  assertEquals(calls.length, 2);
  assertEquals(JSON.parse(calls[1].prompt).thread, [
    {
      who: "person",
      text: "This is only for engine, and only for big changes.",
    },
    {
      who: "you",
      text: "Understood: the full account is for large changes in engine.",
    },
  ]);
  answer({
    reply: "Changed to substantial.",
    resolution: {
      claims: ["why-prs"],
      why: "You asked for the word substantial.",
      alternatives: [{
        changes: [{
          claim: "why-prs",
          effect: "revise",
          scope: "repo:engine (when the change is substantial)",
        }],
      }],
    },
  });
  await second;
  snapshot = engine.snapshot();
  // The newer draft takes the older one's place.
  assertEquals(snapshot.resolutions.length, 1);
  const [latest] = snapshot.resolutions;
  assert(latest.id !== draft.id);
  assertEquals(store.resolution(draft.id)!.state, "stale");

  // Locking it in is the apply, like any other resolution.
  engine.resolve(latest.id, {
    alternative: 1,
    edits: [{ index: 0, reach: "inward" }],
  }, "alice");
  const claim = store.claim("why-prs")!;
  assertEquals([claim.scope, claim.integrity, claim.active], [
    { repos: ["engine"], when: "when the change is substantial" },
    "owner",
    true,
  ]);
  // What he typed is kept as a quote under it. What the agent said is not.
  const quotes = claim.sources.map((source) => source.quote);
  assert(quotes.includes("Say substantial, not large."));
  assert(quotes.every((quote) => !quote.includes("Changed to substantial")));
  assertEquals(
    claim.sources.find((source) =>
      source.quote === "Say substantial, not large."
    )!.kind,
    "view",
  );
  engine.stop();
});

Deno.test("a reply that drafts nothing, cannot be read, or reaches past its claims does no harm", async () => {
  const { engine, store, answer, fail } = rig();
  const target = { kind: "question" as const, id: "nope" };
  assertThrows(() => engine.addContext(target, "Hello", "alice"), ClaimsError);

  const claim = { kind: "claim" as const, id: "tabs" };
  engine.addContext(claim, "Why is this one here at all?", "alice");
  const before = state(store);
  let run = engine.reply();
  answer({
    reply: "It came from an agent's memory, not from words you typed.",
    resolution: {
      claims: ["never-shown"],
      alternatives: [{
        changes: [{ claim: "never-shown", effect: "withdraw" }],
      }],
    },
  });
  await run;
  let [reply] = engine.snapshot().replies;
  assertEquals([reply.state, reply.resolutionId], ["answered", null]);
  assertEquals(engine.snapshot().resolutions, []);
  assert(engine.snapshot().runs[0].outcome!.includes("Left out"));

  // No reply in the answer: tried once more, then said to have failed.
  engine.addContext(claim, "And should I keep it?", "alice");
  run = engine.reply();
  answer("I would rather not answer in JSON.");
  await run;
  assertEquals(engine.snapshot().replies[1].state, "waiting");
  run = engine.reply();
  fail("Failed to authenticate");
  await run;
  [, reply] = engine.snapshot().replies;
  assertEquals([reply.state, reply.text], ["failed", null]);
  assertEquals(state(store), before);
  // His notes are kept whatever came back.
  assertEquals(engine.snapshot().context.length, 2);
  assertThrows(() => engine.reply(), ClaimsError);
  engine.stop();
});

Deno.test("replies keep to their daily bound, and with agents off a note is only kept", async () => {
  const { engine, calls, answer } = rig({ maxSayRunsPerDay: 1 });
  const claim = { kind: "claim" as const, id: "tabs" };
  engine.addContext(claim, "Spaces, actually, in Python files.", "alice");
  const run = engine.reply();
  answer({ reply: "Noted.", resolution: null });
  await run;
  engine.addContext(claim, "And in YAML too, please.", "alice");
  const refused = assertThrows(() => engine.reply(), ClaimsError);
  assertEquals(refused.code, "budget");
  assertEquals(calls.length, 1);
  assertEquals(engine.summary().replies, { today: 1, max: 1, waiting: 1 });
  // Kept, and still waiting for when there is room.
  assertEquals(engine.snapshot().replies.map((reply) => reply.state), [
    "answered",
    "waiting",
  ]);
  engine.stop();

  const off = rig({ agents: false });
  const note = off.engine.addContext(claim, "Spaces in Python.", "alice");
  assertEquals(note.answering, false);
  assertEquals(off.engine.snapshot().replies, []);
  assertEquals(off.engine.snapshot().context.length, 1);
  assertEquals(off.engine.summary().replies.max, 0);
  assertThrows(() => off.engine.reply(), ClaimsError);
  // It is still a reason for the gardener to look, were it on.
  assert(off.store.meta("gardener-dirty"));
  assertEquals(off.calls.length, 0);
  off.engine.stop();

  // A bound of zero keeps notes and asks no agent.
  const none = rig({ maxSayRunsPerDay: 0 });
  assertEquals(
    none.engine.addContext(claim, "Spaces in Python.", "alice").answering,
    false,
  );
  none.engine.stop();

  assertEquals(claimsConfig(undefined).maxSayRunsPerDay, 20);
  assertEquals(claimsConfig({ maxSayRunsPerDay: 3 }).maxSayRunsPerDay, 3);
  assertThrows(() => claimsConfig({ maxSayRunsPerDay: 101 }));
  assertThrows(() => claimsConfig({ maxSayRunsPerDay: -1 }));
});

Deno.test("each decision is a reason for the gardener to look again", async () => {
  const context = rig();
  const { engine, store } = context;
  const resolution = await drafted(context);
  const dirty = () => store.meta("gardener-dirty");
  assert(!dirty());
  engine.update("worktree-first", "confirm", { reach: "inward" }, "alice");
  assert(dirty());
  store.setMeta("gardener-dirty", "");
  engine.resolve(resolution.id, { alternative: 2 }, "alice");
  assert(dirty());
  store.setMeta("gardener-dirty", "");
  engine.addContext(
    { kind: "claim", id: "tabs" },
    "Spaces in Python.",
    "alice",
  );
  assert(dirty());
  engine.stop();
});
