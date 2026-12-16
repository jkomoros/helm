/**
 * Phase 2 of the claims UX audit: the agent that answers a note may say the
 * claim is not a claim, under the gardener's rule; what a reply drafts or
 * sets aside is stored as the reply's; and the word list that pre-selects
 * "just record it" matches only a named outward act. No agent runs here:
 * each call is answered by the test.
 */

import { assert, assertEquals } from "@std/assert";
import { DatabaseSync } from "node:sqlite";
import {
  type AgentAnswer,
  type AgentCall,
  ClaimsEngine,
} from "../src/host/claims/engine.ts";
import { CLASS_RULES } from "../src/host/claims/extract.ts";
import { GARDENER } from "../src/host/claims/gardener.ts";
import {
  classedByHuman,
  looksOutward,
  mayBearOutward,
  REPLY_AGENT,
} from "../src/host/claims/policy.ts";
import { readSay, SAY_SYSTEM, WITHDRAW_ONLY } from "../src/host/claims/say.ts";
import { importSeed } from "../src/host/claims/seed.ts";
import { ClaimsStore } from "../src/host/claims/store.ts";

const TYPED = "typed by the user";

const SEED = {
  claims: [
    {
      id: "shortcuts",
      statement: "I want comprehensive keyboard shortcuts everywhere.",
      kind: "ui",
      scope: "everywhere",
      status: "consistent",
      load: "medium",
      evidence: [
        { quote: "add keyboard shortcuts", origin: TYPED, session: "t1" },
        { quote: "shortcuts for everything", origin: TYPED, session: "t2" },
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
      id: "tabs",
      statement: "Prefer tabs.",
      kind: "style",
      scope: "everywhere",
      status: "consistent",
      load: "low",
      evidence: [{ quote: "tabs please", origin: TYPED, session: "t3" }],
    },
  ],
};

function rig(db = new DatabaseSync(":memory:"), seed: unknown = SEED) {
  const now = Date.parse("2026-12-16T00:00:00.000Z");
  const store = new ClaimsStore(db, () => new Date(now));
  const calls: AgentCall[] = [];
  let settle: PromiseWithResolvers<AgentAnswer> | null = null;
  const engine = new ClaimsEngine({
    store,
    config: { agents: true },
    now: () => new Date(now),
    callAgent: (call) => {
      calls.push(call);
      settle = Promise.withResolvers<AgentAnswer>();
      return { sessionId: `agent-${calls.length}`, result: settle.promise };
    },
  });
  if (seed) importSeed(store, seed, null);
  /** Types a note on a claim and has the agent answer it with `value`. */
  const say = async (id: string, text: string, value: unknown) => {
    const note = engine.addContext({ kind: "claim", id }, text, "alice");
    const run = engine.reply();
    settle!.resolve({ text: JSON.stringify(value), tokens: 0 });
    await run;
    return engine.snapshot().replies.find((reply) => reply.noteId === note.id)!;
  };
  return { store, engine, calls, say };
}

const onNext = (engine: ClaimsEngine, id: string) =>
  engine.snapshot().next.some((item) =>
    item.kind === "affirm" && item.claimId === id
  );

Deno.test("a reply's class sets an untold proposal aside at once, and the reply says so", async () => {
  const { engine, store, calls, say } = rig();
  assert(onNext(engine, "shortcuts"));
  const told = JSON.stringify(engine.snapshot().instructions);
  const reply = await say(
    "shortcuts",
    "Why is this a claim? This was a feature I wanted built.",
    {
      reply: "You asked for helm to have shortcuts, which is a feature.",
      class: "feature",
      // Whatever else it says about a claim it classed is not read.
      resolution: {
        claims: ["shortcuts"],
        why: "x",
        alternatives: [{
          changes: [{ claim: "shortcuts", effect: "withdraw" }],
        }],
      },
    },
  );
  // The agent is given the same definitions the gardener and extractor are.
  assert(calls[0].system.includes(CLASS_RULES));
  const claim = store.claim("shortcuts")!;
  assertEquals([claim.class, claim.classBy, claim.held, claim.retracted], [
    "feature",
    REPLY_AGENT,
    true,
    false,
  ]);
  assertEquals(classedByHuman(claim), false);
  // helm's own record of what happened, for the page to say in plain words.
  assertEquals(reply.outcome, {
    kind: "aside",
    claimId: "shortcuts",
    class: "feature",
  });
  assertEquals(reply.resolutionId, null);
  assertEquals(engine.snapshot().resolutions, []);
  // The card has left Next, and nothing agents are told changed.
  assertEquals(onNext(engine, "shortcuts"), false);
  assertEquals(JSON.stringify(engine.snapshot().instructions), told);
  const [run] = engine.snapshot().runs;
  assert(run.outcome?.includes("set the proposal aside"));
  engine.stop();
});

Deno.test("the same class on an affirmed or active claim is only a suggestion", async () => {
  const { engine, store, say } = rig();
  // Affirmed and told to agents.
  engine.update("number-options", "confirm", { reach: "inward" }, "alice");
  assertEquals(store.claim("number-options")!.active, true);
  const reply = await say("number-options", "Shouldn't helm just do this?", {
    reply: "This reads as a request for helm to number choices itself.",
    class: "feature",
    resolution: null,
  });
  let claim = store.claim("number-options")!;
  assertEquals([claim.class, claim.active, claim.classBy], [
    "nudge",
    true,
    null,
  ]);
  assertEquals(reply.outcome, {
    kind: "suggested",
    claimId: "number-options",
    class: "feature",
  });
  const [proposal] = engine.snapshot().proposals;
  assertEquals(
    [proposal.kind, proposal.claimId, proposal.class, proposal.by],
    ["aside", "number-options", "feature", REPLY_AGENT],
  );
  assertEquals(proposal.state, "open");

  // Affirmed and kept on record, told to no agent: his, so still a suggestion.
  engine.update("tabs", "confirm", { reach: "outward" }, "alice");
  assertEquals(store.claim("tabs")!.active, false);
  const second = await say("tabs", "A linter should hold this.", {
    reply: "This reads as a wish for a check.",
    class: "mechanism",
    resolution: null,
  });
  assertEquals(second.outcome?.kind, "suggested");
  assertEquals(store.claim("tabs")!.class, "nudge");

  // Only his yes sets it aside.
  engine.decideProposal(proposal.id, true, "alice");
  claim = store.claim("number-options")!;
  assertEquals([claim.class, claim.classBy, claim.active], [
    "feature",
    "alice",
    false,
  ]);
  engine.stop();
});

Deno.test("undo brings the proposal back, and no agent sets it aside again", async () => {
  const { engine, store, say } = rig();
  await say("shortcuts", "This is a feature.", {
    reply: "A feature request for helm.",
    class: "feature",
    resolution: null,
  });
  assertEquals(store.claim("shortcuts")!.class, "feature");
  // One press: the "it is a claim after all" action that already exists.
  engine.update("shortcuts", "reclaim", {}, "alice");
  let claim = store.claim("shortcuts")!;
  assertEquals([claim.class, claim.classBy, claim.held], [
    "nudge",
    "alice",
    true,
  ]);
  assertEquals(classedByHuman(claim), true);
  assert(onNext(engine, "shortcuts"));

  // The reply agent reads it as a feature again: nothing happens.
  const again = await say("shortcuts", "Hmm, what is this one?", {
    reply: "It still reads as a feature request.",
    class: "feature",
    resolution: null,
  });
  claim = store.claim("shortcuts")!;
  assertEquals([claim.class, claim.classBy], ["nudge", "alice"]);
  assertEquals(again.outcome, null);
  assertEquals(engine.snapshot().proposals, []);
  assert(
    engine.snapshot().runs[0].outcome?.includes(
      "a class for a claim you sorted yourself",
    ),
  );
  assert(onNext(engine, "shortcuts"));
  engine.stop();
});

Deno.test("a withdraw-only draft from a reply is dropped; one that changes a told claim is kept, as the reply's", async () => {
  const { engine, store, say } = rig();
  const before = JSON.stringify(store.claims());
  const reply = await say("shortcuts", "This is just wrong.", {
    reply: "You're right. I drafted a withdrawal.",
    resolution: {
      claims: ["shortcuts"],
      why: "It is wrong.",
      alternatives: [{
        summary: "Withdraw it.",
        changes: [{ claim: "shortcuts", effect: "withdraw" }],
      }],
    },
  });
  assertEquals(reply.resolutionId, null);
  assertEquals(reply.outcome, { kind: "no-drop" });
  assertEquals(engine.snapshot().resolutions, []);
  // The agent retracted nothing: the proposal still waits for his No.
  assertEquals(JSON.stringify(store.claims()), before);
  assert(onNext(engine, "shortcuts"));
  assert(engine.snapshot().runs[0].outcome?.includes(WITHDRAW_ONLY));

  // Withdrawing a claim he affirmed is a change to apply, and is kept.
  engine.update("number-options", "confirm", { reach: "inward" }, "alice");
  const kept = await say("number-options", "I no longer want this.", {
    reply: "Drafted a withdrawal of the claim agents are told.",
    resolution: {
      claims: ["number-options"],
      why: "You no longer want it.",
      alternatives: [{
        changes: [{ claim: "number-options", effect: "withdraw" }],
      }],
    },
  });
  const [draft] = engine.snapshot().resolutions;
  assertEquals([kept.resolutionId, kept.outcome], [draft.id, null]);
  // Stored as by the reply agent, not the gardener.
  assertEquals(draft.by, REPLY_AGENT);
  assert(draft.by !== GARDENER);
  assertEquals(store.claim("number-options")!.active, true);
  engine.stop();
});

Deno.test("readSay: a class needs one claim in play; alternatives that only drop proposals are cut", () => {
  const { store, engine } = rig();
  engine.update("number-options", "confirm", { reach: "inward" }, "alice");
  const shown = store.claims();
  const texts = shown.map((claim) => claim.text);
  const answer = (value: unknown) => JSON.stringify(value);
  // About several claims: no class is read, and nothing else either.
  let read = readSay(answer({ reply: "r", class: "feature" }), shown, texts);
  assertEquals([read.class, read.resolution], [null, null]);
  assert(read.dropped);
  // An unknown class is not guessed at.
  read = readSay(
    answer({ reply: "r", class: "wrong" }),
    shown,
    texts,
    "shortcuts",
  );
  assertEquals(read.class, null);
  assert(read.dropped);
  // "nudge" and null are no class.
  read = readSay(
    answer({ reply: "r", class: "nudge" }),
    shown,
    texts,
    "shortcuts",
  );
  assertEquals([read.class, read.dropped], [null, null]);
  read = readSay(
    answer({ reply: "r", class: "mechanism" }),
    shown,
    texts,
    "shortcuts",
  );
  assertEquals(read.class, { id: "shortcuts", class: "mechanism" });
  // Two readings: the one that only drops a proposal is cut, the other kept.
  read = readSay(
    answer({
      reply: "r",
      resolution: {
        claims: ["shortcuts", "number-options"],
        why: "w",
        alternatives: [
          { changes: [{ claim: "shortcuts", effect: "withdraw" }] },
          {
            changes: [
              { claim: "shortcuts", effect: "withdraw" },
              { claim: "number-options", effect: "keep" },
            ],
          },
          {
            changes: [{
              claim: "shortcuts",
              effect: "revise",
              text: "Offer a keyboard shortcut for every action you add.",
            }],
          },
        ],
      },
    }),
    shown,
    texts,
  );
  assertEquals(read.resolution?.alternatives.map((item) => item.n), [1, 2]);
  assertEquals(read.resolution?.alternatives[1].changes[0].effect, "revise");
  assertEquals([read.dropped, read.withdrawOnly], [WITHDRAW_ONLY, false]);
  // The prompt says the same.
  assert(SAY_SYSTEM.includes("Never draft a resolution whose only change"));
  engine.stop();
});

Deno.test("a resolution stored as the gardener's with a note behind it is relabelled as the reply's", () => {
  const db = new DatabaseSync(":memory:");
  const { store, engine } = rig(db);
  const basis = { shortcuts: "x" };
  const alternatives = [{
    n: 1,
    summary: "",
    changes: [{ effect: "withdraw" as const, claimId: "shortcuts" }],
  }];
  // As phase 1 and before stored them.
  const fromNote = store.addResolution({
    claimIds: ["shortcuts"],
    why: "from a note",
    alternatives,
    by: GARDENER,
    about: { kind: "claim", id: "shortcuts" },
    basis,
  });
  const fromGardener = store.addResolution({
    claimIds: ["tabs"],
    why: "the gardener's own",
    alternatives,
    by: GARDENER,
    about: null,
    basis,
  });
  engine.stop();
  // The next start of helm opens the same database.
  const reopened = new ClaimsStore(db);
  assertEquals(reopened.resolution(fromNote.id)!.by, REPLY_AGENT);
  assertEquals(reopened.resolution(fromGardener.id)!.by, GARDENER);
  // And a reply stored before outcomes were recorded reads as having none.
  const note = reopened.addContext({
    target: { kind: "claim", id: "tabs" },
    text: "old",
    by: "alice",
  });
  reopened.awaitReply(note.id);
  assertEquals(reopened.replies()[0].outcome, null);
});

const OUTWARD: [string, boolean][] = [
  // Named outward acts.
  ["Push feature branches without asking.", true],
  ["Never force-push.", true],
  ["Merge the PR once the checks pass.", true],
  ["Commit and land proactively, without asking.", true],
  ["Deploy to staging after every merge.", true],
  ["Publish the package when the version is bumped.", true],
  ["Post a summary in Slack when you finish.", true],
  ["Send the weekly report to the team.", true],
  ["Email the customer when the fix ships.", true],
  ["Comment on the issue when you start work on it.", true],
  ["Delete merged branches.", true],
  ["Use rm -rf on build directories freely.", true],
  ["Open a draft PR early.", true],
  ["Close stale pull requests.", true],
  ["Never run gh pr merge yourself.", true],
  ["Cut a release when main is green.", true],
  // Common words alone: the two the audit saw, and their like.
  ["Run the tests without asking first", false],
  ["No emoji in commit messages", false],
  ["Go ahead and fix lint errors on your own.", false],
  ["Don't ask before installing dev dependencies.", false],
  ["Push back when you think I am wrong.", false],
  ["Keep PR descriptions short and lead with why.", false],
  ["Remove dead code when you see it.", false],
  ["Drop the preamble and get to the point.", false],
  ["Send me a summary when you finish.", false],
  ["Resolve merge conflicts yourself.", false],
  ["Write a post-mortem after every outage.", false],
  ["The landing page copy should be plain.", false],
  ["Reset the test database between runs.", false],
  ["Lead with the key insight.", false],
  ["Never store secrets in the repository.", false],
  ["Start every task in a fresh git worktree.", false],
  ["Number the options when you offer a choice.", false],
  ["Release notes should be one paragraph.", false],
  ["Allow long lines in tests.", false],
];

Deno.test("looksOutward flags a named outward act, and no common word alone", () => {
  for (const [text, outward] of OUTWARD) {
    assertEquals(looksOutward(text), outward, text);
  }
  // The wide list still guards what a writer may draft.
  assert(mayBearOutward("Run the tests without asking first"));
  assert(mayBearOutward("No emoji in commit messages"));
});

Deno.test("flagged is worked out again for claims not yet decided, once, and decided ones are left alone", () => {
  const db = new DatabaseSync(":memory:");
  const seed = {
    claims: [
      ["run-tests", "Run the tests without asking first"],
      ["no-emoji", "No emoji in commit messages"],
      ["push-unasked", "Push feature branches without asking."],
      ["draft-pr", "Open a draft PR early."],
      ["decided", "Go ahead and fix lint errors on your own."],
      ["gone", "Don't ask before installing dev dependencies."],
    ].map(([id, statement]) => ({
      id,
      statement,
      scope: "everywhere",
      status: "consistent",
      load: "medium",
      evidence: [{ quote: "do that", origin: TYPED, session: "t1" }],
    })).concat([{
      id: "seed-said",
      statement: "Use the staging cluster for experiments.",
      scope: "everywhere",
      status: "consistent",
      load: "medium",
      evidence: [{ quote: "staging is fine", origin: TYPED, session: "t1" }],
      // The seed's own word, which no list explains.
      needs_explicit_confirmation: true,
    } as never]),
  };
  const first = rig(db, seed);
  // As the wide list had marked them before it was narrowed.
  for (
    const id of ["run-tests", "no-emoji", "push-unasked", "decided", "gone"]
  ) first.store.amend(id, { flagged: true }, "seed", "write");
  first.store.amend("draft-pr", { flagged: false }, "seed", "write");
  assertEquals(first.store.claim("seed-said")!.flagged, true);
  first.engine.update("decided", "confirm", { reach: "outward" }, "alice");
  first.engine.update("gone", "reject", {}, "alice");
  first.engine.stop();

  const flags = (store: ClaimsStore) =>
    Object.fromEntries(
      store.claims().map((claim) => [claim.id, claim.flagged]),
    );
  const second = rig(db, null);
  const active = JSON.stringify(second.store.claims({ active: true }));
  second.engine.start();
  assertEquals(flags(second.store), {
    "run-tests": false,
    "no-emoji": false,
    "push-unasked": true,
    "draft-pr": true,
    "seed-said": true,
    // He said which kind it is, or dropped it: not touched.
    decided: true,
    gone: true,
  });
  // The affirm card's primary button is the plain yes again.
  assertEquals(second.store.claim("run-tests")!.outward, null);
  assertEquals(
    JSON.stringify(second.store.claims({ active: true })),
    active,
  );
  // Once per database: a later start does not go over them again.
  second.store.amend("run-tests", { flagged: true }, "seed", "write");
  second.engine.stop();
  const third = rig(db, null);
  third.engine.start();
  assertEquals(third.store.claim("run-tests")!.flagged, true);
  third.engine.stop();
});
