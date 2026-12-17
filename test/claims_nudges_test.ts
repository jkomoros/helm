/**
 * A claim is a nudge, and nothing else; and a nudge is offered once the
 * human has repeated it. What an agent classes as a feature request or a
 * wish for a mechanism is set aside and reaches no queue and no question;
 * an agent's class never touches a claim the human affirmed; the human's own
 * "not a claim" is kept, shown as an example and not proposed again; a
 * repeat lands under the proposal it repeats; a proposal is offered after
 * enough distinct sessions; and a repeat to an agent that had been told is
 * counted. No agent runs here: each call is answered by the test.
 */

import { assert, assertEquals, assertRejects, assertThrows } from "@std/assert";
import { DatabaseSync } from "node:sqlite";
import { buildRequest } from "../src/client/claims-view.ts";
import {
  type AgentAnswer,
  type AgentCall,
  ClaimsEngine,
  ClaimsError,
} from "../src/host/claims/engine.ts";
import { SENT_TAG } from "../src/host/claims/policy.ts";
import { saidOf, saidText, suggestedScope } from "../src/host/claims/score.ts";
import { importSeed } from "../src/host/claims/seed.ts";
import { ClaimsStore } from "../src/host/claims/store.ts";
import type {
  Claim,
  NextItem,
  Scope,
  Source,
} from "../src/host/claims/types.ts";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import type { Command } from "../src/host/types.ts";
import { parseClientMessage } from "../src/web/protocol.ts";
import { FakeDriver } from "./fake-driver.ts";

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
      ],
    },
    {
      id: "sidebar-branch",
      statement: "The helm sidebar should show each session's branch.",
      kind: "helm",
      scope: "everywhere",
      status: "consistent",
      load: "medium",
      evidence: [
        {
          quote: "show the branch in the sidebar",
          origin: TYPED,
          session: "t1",
        },
        {
          quote: "sidebar needs the branch name",
          origin: TYPED,
          session: "t3",
        },
      ],
    },
    {
      id: "block-main",
      statement: "helm should refuse any push to main.",
      kind: "git",
      scope: "everywhere",
      status: "consistent",
      load: "high",
      evidence: [
        {
          quote: "make helm block pushes to main",
          origin: TYPED,
          session: "t2",
        },
        { quote: "a guard on main please", origin: TYPED, session: "t4" },
      ],
    },
  ],
};

const QUESTIONS = {
  questions: [{
    id: "q-sidebar",
    rank: 1,
    claim_ids: ["sidebar-branch"],
    question: "Show the branch always, or only for worktrees?",
    options: [{ n: 1, text: "Always." }, { n: 2, text: "Only worktrees." }],
  }],
};

interface Rig {
  store: ClaimsStore;
  engine: ClaimsEngine;
  calls: AgentCall[];
  answer(value: unknown): void;
  tick(ms: number): void;
  /** The sessions said to have been told each claim. */
  told: Set<string>;
}

function rig(
  config: Record<string, unknown> = {},
  seed: { claims: unknown; questions?: unknown } | null = null,
): Rig {
  let now = Date.parse("2026-12-15T00:00:00.000Z");
  const store = new ClaimsStore(
    new DatabaseSync(":memory:"),
    () => new Date(now),
  );
  const calls: AgentCall[] = [];
  const told = new Set<string>();
  let settle: PromiseWithResolvers<AgentAnswer> | null = null;
  const engine = new ClaimsEngine({
    store,
    config: { agents: true, ...config },
    now: () => new Date(now),
    wasTold: (sessionId, claimId) => told.has(`${sessionId} ${claimId}`),
    callAgent: (call) => {
      calls.push(call);
      settle = Promise.withResolvers<AgentAnswer>();
      return { sessionId: `agent-${calls.length}`, result: settle.promise };
    },
  });
  if (seed) importSeed(store, seed, seed.questions ?? null);
  return {
    store,
    engine,
    calls,
    answer: (value) =>
      settle!.resolve({ text: JSON.stringify(value), tokens: 0 }),
    tick: (ms) => now += ms,
    told,
  };
}

let seq = 0;

/** The human types `typed` in `session`, and the extractor answers `items`. */
async function typed(
  rig: Rig,
  session: string,
  repo: string,
  text: string,
  items: (prompt: {
    claims: { id: string; text: string; state: string }[];
    set_aside: { id: string; text: string; class: string }[];
  }) => unknown[],
) {
  rig.engine.capture({
    sessionId: session,
    seq: ++seq,
    typed: text,
    context: null,
    repo,
  });
  rig.tick(1_000);
  const run = rig.engine.extract();
  const prompt = JSON.parse(rig.calls.at(-1)!.prompt);
  rig.answer({ items: items(prompt) });
  await run;
  return prompt;
}

function affirmCards(engine: ClaimsEngine) {
  return engine.snapshot().next.filter((item) =>
    item.kind === "affirm"
  ) as Extract<NextItem, { kind: "affirm" }>[];
}

function offered(engine: ClaimsEngine): string[] {
  return affirmCards(engine).map((item) => item.claimId);
}

/** Every claim id anything in the queue or an open question is about. */
function asked(engine: ClaimsEngine): string[] {
  const snapshot = engine.snapshot();
  return [
    ...offered(engine),
    ...snapshot.questions.filter((question) => question.state === "open")
      .flatMap((question) => question.claimIds),
    ...snapshot.resolutions.flatMap((resolution) => resolution.claimIds),
    ...snapshot.proposals.filter((proposal) => proposal.state === "open")
      .map((proposal) => proposal.claimId),
  ];
}

Deno.test("what the extractor classes as a feature request or a mechanism is set aside: no card, no question, no gardener", async () => {
  const r = rig();
  await typed(
    r,
    "s1",
    "helm",
    "The sidebar should always show which branch a session is on.",
    () => [{
      message: 1,
      type: "new",
      class: "feature",
      statement: "The sidebar shows each session's branch.",
      load: "high",
      quote: "The sidebar should always show which branch a session is on.",
    }],
  );
  await typed(
    r,
    "s2",
    "helm",
    "Add a hook so nobody can commit to main directly, ever.",
    () => [{
      message: 1,
      type: "new",
      class: "mechanism",
      statement: "A hook refuses commits to main.",
      load: "high",
      quote: "Add a hook so nobody can commit to main directly",
    }, {
      message: 1,
      type: "new",
      class: "something-else",
      statement: "Never commit to main directly.",
      load: "medium",
      quote: "nobody can commit to main directly, ever",
    }],
  );
  const claims = r.store.claims();
  const feature = claims.find((claim) => claim.class === "feature")!;
  const mechanism = claims.find((claim) => claim.class === "mechanism")!;
  // An unknown class reads as a nudge: it is the one that can still be asked.
  const nudge = claims.find((claim) => claim.class === "nudge")!;
  assertEquals([feature.classBy, mechanism.classBy, nudge.classBy], [
    "extractor",
    "extractor",
    null,
  ]);
  // Kept on record with the quote, held, told to no agent.
  assertEquals(feature.sources[0].quote.includes("sidebar"), true);
  assertEquals([feature.held, feature.active], [true, false]);
  const summary = r.engine.summary();
  assertEquals([summary.aside, summary.proposed], [2, 1]);
  // High load would have offered a nudge after one saying. Not these.
  assertEquals(asked(r.engine), []);
  assertEquals(summary.next, 0);
  // Neither has a score, so neither is in front of the gardener.
  const scores = r.engine.snapshot().scores;
  assertEquals(Object.keys(scores), [nudge.id]);
  // And neither is shown to the extractor as a claim, nor as an example:
  // an agent's sorting is never one.
  const prompt = await typed(
    r,
    "s3",
    "helm",
    "Carry on with the work please.",
    () => [],
  );
  assertEquals(prompt.claims.map((claim: { id: string }) => claim.id), [
    nudge.id,
  ]);
  assertEquals(prompt.set_aside, []);
  // Nothing a set-aside item says can be confirmed or released into agents.
  assertThrows(
    () => r.engine.update(feature.id, "confirm", { reach: "inward" }, "alice"),
    ClaimsError,
    "set aside",
  );
  assertThrows(
    () => r.engine.update(feature.id, "release-hold", {}, "alice"),
    ClaimsError,
    "set aside",
  );
  r.engine.stop();
});

Deno.test("the gardener may set aside a held claim nobody affirmed, and what it says about it besides is not read", async () => {
  const r = rig({}, { ...SEED, questions: QUESTIONS });
  assert(asked(r.engine).includes("sidebar-branch"));
  const run = r.engine.garden();
  const prompt = JSON.parse(r.calls[0].prompt);
  assert(
    prompt.claims.some((claim: { id: string }) => claim.id === "block-main"),
  );
  r.answer({
    classes: [
      { id: "sidebar-branch", class: "feature", why: "About helm's sidebar." },
      { id: "block-main", class: "mechanism", why: "A guard, not a habit." },
      { id: "worktree-first", class: "nonsense", why: "?" },
      { id: "not-shown", class: "feature", why: "?" },
    ],
    // About things it just said are not claims: none of it is read.
    affirm: [{ id: "block-main", why: "Much rides on it." }],
    questions: [{
      claims: ["sidebar-branch"],
      question: "Which sessions?",
      options: [{ text: "All" }],
    }],
    resolutions: [{
      claims: ["block-main", "sidebar-branch"],
      why: "x",
      alternatives: [{
        summary: "y",
        changes: [{ claim: "block-main", effect: "withdraw" }],
      }],
    }],
    links: [{ from: "block-main", type: "related", to: "worktree-first" }],
  });
  await run;
  const byId = new Map(r.store.claims().map((claim) => [claim.id, claim]));
  assertEquals(
    [
      byId.get("sidebar-branch")!.class,
      byId.get("block-main")!.class,
      byId.get("worktree-first")!.class,
    ],
    ["feature", "mechanism", "nudge"],
  );
  assertEquals(byId.get("block-main")!.classBy, "gardener");
  // The seed's question about the feature request is closed, and nothing
  // new is asked, drafted, linked or recommended about either.
  assertEquals(asked(r.engine), ["worktree-first"]);
  assertEquals(r.engine.snapshot().links.length, 0);
  assertEquals(r.store.question("q-sidebar")!.state, "dismissed");
  assertEquals(r.engine.summary().aside, 2);
  // A later pass is not shown them at all.
  r.engine.update("worktree-first", "edit", { load: "medium" }, "alice");
  assertThrows(() => r.engine.garden(), ClaimsError, "too little");
  r.engine.stop();
});

Deno.test("an agent's class never sets aside a claim the human affirmed: it is only a suggestion, and their no ends it", async () => {
  const r = rig({}, SEED);
  r.engine.update("sidebar-branch", "confirm", { reach: "inward" }, "alice");
  r.engine.update("block-main", "confirm", { reach: "inward" }, "alice");
  const session = { repoName: "helm", provider: "claude" };
  const told = () => r.engine.instructionsFor(session);
  assert(told().includes("sidebar"));
  const before = told();

  const classes = [
    { id: "sidebar-branch", class: "feature", why: "About helm's sidebar." },
    { id: "block-main", class: "mechanism", why: "A guard." },
  ];
  let run = r.engine.garden();
  r.answer({ classes });
  await run;
  // Nothing agents are told has changed, and both are still claims.
  assertEquals(told(), before);
  assertEquals(r.engine.summary().aside, 0);
  const proposals = r.engine.snapshot().proposals;
  assertEquals(
    proposals.map((
      proposal,
    ) => [proposal.kind, proposal.claimId, proposal.class]),
    [["aside", "sidebar-branch", "feature"], [
      "aside",
      "block-main",
      "mechanism",
    ]],
  );
  assertEquals(
    r.engine.snapshot().next.filter((item) => item.kind === "proposal").length,
    2,
  );

  // His yes sets one aside: agents stop being told it.
  r.engine.decideProposal(proposals[0].id, true, "alice");
  const aside = r.store.claim("sidebar-branch")!;
  assertEquals([aside.class, aside.classBy, aside.active], [
    "feature",
    "alice",
    false,
  ]);
  assert(!told().includes("sidebar"));
  // His no keeps the other a claim, by his word, and it is told as before.
  r.engine.decideProposal(proposals[1].id, false, "alice");
  const kept = r.store.claim("block-main")!;
  assertEquals([kept.class, kept.classBy, kept.active], [
    "nudge",
    "alice",
    true,
  ]);

  // The gardener saying so again changes nothing and suggests nothing.
  r.tick(60_000);
  r.engine.addContext(
    { kind: "claim", id: "block-main" },
    "still a claim",
    "alice",
  );
  run = r.engine.garden();
  r.answer({ classes: [classes[1]] });
  await run;
  assertEquals(r.store.claim("block-main")!.active, true);
  assertEquals(
    r.engine.snapshot().proposals.filter((proposal) =>
      proposal.state === "open"
    ),
    [],
  );
  assert(r.store.runs(1)[0].outcome!.includes("you sorted yourself"));
  r.engine.stop();
});

Deno.test("his own 'not a claim' needs no agent, is shown as an example, takes a repeat as a quote and is not proposed again", async () => {
  const off = rig({ agents: false }, SEED);
  assert(offered(off.engine).includes("sidebar-branch"));
  off.engine.update(
    "sidebar-branch",
    "set-aside",
    { class: "feature" },
    "alice",
  );
  assert(!offered(off.engine).includes("sidebar-branch"));
  assertEquals(off.store.claim("sidebar-branch")!.classBy, "alice");
  assertThrows(
    () => off.engine.update("block-main", "set-aside", {}, "alice"),
    ClaimsError,
    "Say which",
  );
  // With agents off nothing is classed by a model, and nothing was called.
  assertEquals(off.calls.length, 0);
  off.engine.stop();

  const r = rig({}, SEED);
  r.engine.update("sidebar-branch", "set-aside", { class: "feature" }, "alice");
  r.tick(1_000);
  r.engine.update("block-main", "set-aside", { class: "mechanism" }, "alice");
  const words = "Again: the sidebar should show the branch for every session.";
  const prompt = await typed(r, "s1", "helm", words, (prompt) => {
    // The newest of his decisions first, each with the class he gave.
    assertEquals(
      prompt.set_aside.map((item) => [item.id, item.class]),
      [["block-main", "mechanism"], ["sidebar-branch", "feature"]],
    );
    return [{
      message: 1,
      type: "evidence",
      claim: "sidebar-branch",
      stance: "against",
      quote: "the sidebar should show the branch for every session",
    }, {
      // The same words as what he set aside: not a new proposal.
      message: 1,
      type: "new",
      class: "nudge",
      statement: "The helm sidebar should show each session's branch.",
      quote: "Again: the sidebar should show the branch",
    }];
  });
  assert(
    !prompt.claims.some((claim: { id: string }) =>
      claim.id === "sidebar-branch"
    ),
  );
  const aside = r.store.claim("sidebar-branch")!;
  // One more quote of his under it, and nothing argued with what is no claim.
  assertEquals(aside.sources.length, 4);
  assert(aside.sources.every((source) => source.stance === "for"));
  assertEquals(r.store.claims().length, 3);
  assertEquals(asked(r.engine), ["worktree-first"]);
  assertEquals(r.engine.snapshot().questions.length, 0);

  // The gardener is shown the same examples, and never the items themselves.
  assertThrows(() => r.engine.garden(), ClaimsError, "too little");
  r.engine.add("Number the options you give me.", {}, "alice");
  const pass = r.engine.garden();
  const shown = JSON.parse(r.calls.at(-1)!.prompt);
  assertEquals(
    shown.set_aside.map((item: { id: string }) => item.id).sort(),
    ["block-main", "sidebar-branch"],
  );
  assert(
    !shown.claims.some((claim: { id: string }) => claim.id === "block-main"),
  );
  r.answer({});
  await pass;

  // "It is a claim after all": back as a proposal, held, and offered.
  const back = r.engine.update("block-main", "reclaim", {}, "alice");
  assertEquals([back.class, back.classBy, back.held, back.active], [
    "nudge",
    "alice",
    true,
    false,
  ]);
  assert(offered(r.engine).includes("block-main"));
  assertThrows(
    () => r.engine.update("block-main", "reclaim", {}, "alice"),
    ClaimsError,
    "a claim already",
  );
  r.engine.stop();
});

Deno.test("a repeat lands under the pending proposal, and it is offered once said in enough distinct sessions", async () => {
  const r = rig();
  const statement = "Lead a PR description with why the change was made.";
  await typed(r, "s1", "helm", "PR descriptions should lead with why.", () => [{
    message: 1,
    type: "new",
    class: "nudge",
    statement,
    load: "medium",
    quote: "PR descriptions should lead with why.",
  }]);
  const [proposal] = r.store.claims();
  assertEquals([proposal.integrity, proposal.held], ["unscreened", true]);
  // Said once: it waits quietly in Proposed.
  assertEquals(offered(r.engine), []);
  assertEquals(r.engine.summary().proposed, 1);

  // Said again in the same session: one more quote, still one session.
  let prompt = await typed(
    r,
    "s1",
    "helm",
    "As I said, start the PR text with the why.",
    (prompt) => [{
      message: 1,
      type: "evidence",
      claim: prompt.claims[0].id,
      stance: "for",
      quote: "start the PR text with the why",
    }],
  );
  // The pending proposal was shown, as waiting.
  assertEquals(prompt.claims, [{
    id: proposal.id,
    text: statement,
    state: "waiting",
  }]);
  assertEquals(r.store.claims().length, 1);
  assertEquals(r.store.claim(proposal.id)!.sources.length, 2);
  assertEquals(offered(r.engine), []);

  // Said in a second session, in another repository, in the extractor's own
  // rewording of the statement: it still lands under the proposal.
  prompt = await typed(
    r,
    "s2",
    "engine",
    "Please put the why first in the PR description.",
    () => [{
      message: 1,
      type: "new",
      class: "nudge",
      statement: statement.toUpperCase(),
      quote: "put the why first in the PR description",
    }],
  );
  const repeated = r.store.claim(proposal.id)!;
  assertEquals(r.store.claims().length, 1);
  assertEquals(repeated.sources.length, 3);
  // Still a proposal: a quote changes nothing about the claim itself.
  assertEquals(
    [repeated.integrity, repeated.held, repeated.active, repeated.text],
    ["unscreened", true, false, statement],
  );
  const [card] = affirmCards(r.engine);
  assertEquals(card.claimId, proposal.id);
  assertEquals(
    card.said,
    "3 times, in 2 sessions: twice in helm, once in engine",
  );
  assert(
    card.reasons.some((reason) =>
      reason.includes("repeated: you said it in 2 different sessions")
    ),
  );
  // Said in two repositories: everywhere is suggested, in place of the one
  // it was first said in.
  assertEquals(repeated.scope, { repos: ["helm"] });
  assertEquals(card.scope, {});

  // The more sessions, the higher it ranks.
  const rank = card.rank;
  await typed(
    r,
    "s3",
    "engine",
    "Why first in PR descriptions, again.",
    () => [{
      message: 1,
      type: "evidence",
      claim: proposal.id,
      stance: "for",
      quote: "Why first in PR descriptions",
    }],
  );
  assert(affirmCards(r.engine)[0].rank > rank);

  // His yes on the card applies it where the card said.
  const yes = r.engine.update(proposal.id, "confirm", {
    reach: "inward",
    scope: "everywhere",
  }, "alice");
  assertEquals([yes.active, yes.scope, yes.integrity], [true, {}, "owner"]);
  r.engine.stop();
});

Deno.test("the offer threshold is a config number, and a high-load nudge is offered after one saying", async () => {
  const propose = async (r: Rig, load: string) => {
    await typed(
      r,
      "s1",
      "helm",
      "Never rewrite history on a shared branch.",
      () => [{
        message: 1,
        type: "new",
        class: "nudge",
        statement: "Never rewrite history on a shared branch.",
        load,
        quote: "Never rewrite history on a shared branch.",
      }],
    );
    return offered(r.engine).length;
  };
  assertEquals(await propose(rig(), "medium"), 0);
  assertEquals(await propose(rig(), "high"), 1);
  assertEquals(await propose(rig({ offerAfterSessions: 1 }), "medium"), 1);
  const three = rig({ offerAfterSessions: 3 });
  assertEquals(three.engine.summary().offerAfterSessions, 3);
  // Out of bounds is clamped, like the other numbers.
  assertEquals(
    rig({ offerAfterSessions: 99 }).engine.summary().offerAfterSessions,
    10,
  );
  // The seed's claims count as repeats with nothing special: a model's
  // wording said in two old transcripts is offered.
  const seeded = rig({}, {
    claims: [{
      id: "two-sessions",
      statement: "Say what you verified.",
      status: "uncertain",
      evidence: [
        { quote: "tell me what you checked", origin: TYPED, session: "t1" },
        { quote: "what did you verify?", origin: TYPED, session: "t2" },
      ],
    }, {
      id: "one-session",
      statement: "Use British spelling.",
      status: "uncertain",
      evidence: [
        { quote: "colour, not color", origin: TYPED, session: "t1" },
        { quote: "British spelling please", origin: TYPED, session: "t1" },
      ],
    }],
  });
  assertEquals(offered(seeded.engine), ["two-sessions"]);
});

function quote(repo: string | null, text = "do it this way"): Source {
  return {
    id: 0,
    claimId: "c",
    quote: text,
    stance: "for",
    context: null,
    kind: "typed",
    sessionId: `s-${repo}`,
    messageRef: null,
    repo,
    told: false,
    statedAt: null,
    attachedBy: "extractor",
    createdAt: "",
  };
}

Deno.test("the suggested scope comes from where it was said, in code", () => {
  const suggest = (scope: Scope, sources: Source[]) =>
    suggestedScope({ scope, sources } as Claim);
  // All from one repository: that repository.
  assertEquals(suggest({}, [quote("helm"), quote("helm")]), {
    repos: ["helm"],
  });
  // Already there: nothing to suggest.
  assertEquals(suggest({ repos: ["helm"] }, [quote("helm")]), null);
  // Two or more: everywhere.
  assertEquals(
    suggest({ repos: ["helm"] }, [quote("helm"), quote("Engine")]),
    {},
  );
  // Unless his own words name one of them.
  assertEquals(
    suggest({}, [quote("helm"), quote("engine", "in engine, do it this way")]),
    { repos: ["engine"] },
  );
  // A word that only contains the name does not name it.
  assertEquals(
    suggest({ repos: ["helm"] }, [
      quote("helm"),
      quote("engine", "overwhelmed by reengineered options"),
    ]),
    {},
  );
  // A condition in words and a provider stay; only repositories move.
  assertEquals(
    suggest({ repos: ["helm"], providers: ["codex"], when: "on a PR" }, [
      quote("helm"),
      quote("engine"),
    ]),
    { providers: ["codex"], when: "on a PR" },
  );
  // No quote says where, or only words against it do: nothing to go on.
  assertEquals(suggest({ repos: ["helm"] }, [quote(null)]), null);
  assertEquals(
    suggest({}, [{ ...quote("helm"), stance: "against" }]),
    null,
  );
  assertEquals(
    saidText(saidOf({ sources: [quote("helm"), quote(null)] } as Claim)),
    "twice, in 2 sessions: once in helm, once elsewhere",
  );
  assertEquals(
    saidText(saidOf({ sources: [quote("helm")] } as Claim)),
    "once, in helm",
  );
  assertEquals(saidText(saidOf({ sources: [] as Source[] } as Claim)), null);
});

Deno.test("a nudge he affirmed and still has to repeat to an agent that was told it is counted, and the gardener sees the count", async () => {
  const r = rig();
  const claim = r.engine.add("Number the options you give me.", {
    reach: "inward",
  }, "alice");
  r.engine.add("Keep replies short.", { reach: "inward" }, "alice");
  assertEquals(claim.active, true);
  r.tick(60_000);
  const again = (session: string, text: string) =>
    typed(r, session, "helm", text, () => [{
      message: 1,
      type: "evidence",
      claim: claim.id,
      stance: "for",
      quote: text,
    }]);
  // A session that was never given the claim: a repeat, but not this kind.
  await again("untold", "Please number the options for me.");
  assertEquals(r.store.claim(claim.id)!.sources.at(-1)!.told, false);
  // A session whose record says it had the claim.
  r.told.add(`told ${claim.id}`);
  await again("told", "I asked you to number the options!");
  await again("told", "Number them. The options. Again.");
  const after = r.store.claim(claim.id)!;
  assertEquals(after.sources.filter((source) => source.told).length, 2);
  assert(r.store.runs(1)[0].outcome!.includes("said again"));
  const score = r.engine.snapshot().scores[claim.id];
  assert(
    score.reasons.some((reason) =>
      reason.includes("said it again twice to an agent that had been told it")
    ),
  );
  // Nothing else about the claim changed: it is still told as it was.
  assertEquals([after.active, after.text], [true, claim.text]);

  const run = r.engine.garden();
  const prompt = JSON.parse(r.calls.at(-1)!.prompt);
  const shown = prompt.claims.find((item: { id: string }) =>
    item.id === claim.id
  );
  assertEquals(shown.said_again_after_told, 2);
  assertEquals(shown.said, { times: 4, sessions: 3 });
  assert(
    !("said_again_after_told" in
      prompt.claims.find((item: { id: string }) => item.id !== claim.id)),
  );
  // It can draft clearer words, which only his apply makes the claim.
  r.answer({
    resolutions: [{
      claims: [claim.id],
      why: "He keeps having to repeat it.",
      alternatives: [{
        summary: "Say it more plainly.",
        changes: [{
          claim: claim.id,
          effect: "revise",
          text: "Whenever you offer me a choice, number each option.",
        }],
      }],
    }],
  });
  await run;
  assertEquals(r.store.claim(claim.id)!.text, claim.text);
  assertEquals(r.engine.snapshot().resolutions.length, 1);
  r.engine.stop();
});

Deno.test("a database from before classes and repeats opens with every claim what it was", () => {
  const db = new DatabaseSync(":memory:");
  const first = new ClaimsStore(db);
  first.write({
    id: "old",
    text: "Keep commits small.",
    kind: "git",
    scope: {},
    load: "medium",
    integrity: "owner",
    author: "owner:alice",
    held: false,
    outward: false,
  }, "alice");
  first.addSource({
    claimId: "old",
    quote: "small commits",
    stance: "for",
    context: null,
    kind: "view",
    sessionId: null,
    messageRef: null,
    repo: null,
    statedAt: null,
    attachedBy: "alice",
  });
  // As it was before this change: none of the new columns.
  db.exec(`
    ALTER TABLE claims DROP COLUMN class;
    ALTER TABLE claims DROP COLUMN class_by;
    ALTER TABLE claims DROP COLUMN sent_at;
    ALTER TABLE claim_sources DROP COLUMN told;
  `);
  const store = new ClaimsStore(db);
  const claim = store.claim("old")!;
  assertEquals(
    [claim.class, claim.classBy, claim.sentAt, claim.active, claim.held],
    ["nudge", null, null, true, false],
  );
  assertEquals(claim.sources[0].told, false);
  assertEquals(store.counts().active, 1);
  assertEquals(store.counts().aside, 0);
  // Opening it again is harmless.
  assertEquals(new ClaimsStore(db).claim("old")!.active, true);
});

Deno.test("sending a set-aside item to be built is his own message: prefilled, marked once sent, and not read for steers again", () => {
  const r = rig({ agents: false }, SEED);
  r.engine.update("block-main", "set-aside", { class: "mechanism" }, "alice");
  const claim = r.store.claim("block-main")!;
  const request = buildRequest(claim);
  assert(request.startsWith(`${SENT_TAG}: a rule to enforce mechanically`));
  // His quoted words, and helm's summary marked as a model's.
  assert(request.includes("> make helm block pushes to main"));
  assert(request.includes("a model's wording"));
  assert(request.includes("block-main"));
  // Sent from the feedback box, it reaches the orchestrator as a prompt he
  // typed. That prompt is not queued to be read for steers a second time.
  r.engine.capture({
    sessionId: "orchestrator",
    seq: 1,
    typed: request,
    context: null,
    repo: "helm",
  });
  assertEquals(r.engine.summary().queued, 0);
  assertThrows(
    () => r.engine.update("worktree-first", "sent", {}, "alice"),
    ClaimsError,
    "set aside",
  );
  const sent = r.engine.update("block-main", "sent", {}, "alice");
  assert(sent.sentAt !== null);
  assertEquals(sent.class, "mechanism");
  r.engine.stop();
});

Deno.test("through the page's door: 'not a claim' and 'a claim after all' are commands, and the host says whether a session was told", async () => {
  const cwd = Deno.makeTempDirSync({ prefix: "helm-nudges-" });
  const dataDir = Deno.makeTempDirSync({ prefix: "helm-nudges-data-" });
  try {
    const driver = new FakeDriver();
    let next = 0;
    const host = new AgentHost({
      store: new Store(":memory:"),
      drivers: [driver],
      config: {
        profiles: ["~/.claude"],
        defaultProfile: "~/.claude",
        defaultMode: "auto",
        defaultSandbox: true,
        idleReleaseMinutes: 0,
        dataDir,
        resumeInterrupted: false,
        claims: { agents: true, extractDelayMinutes: 1 },
      },
      newId: () => `id-${++next}`,
      resolveRepo: (dir) => ({ repoRoot: dir, externalGitDir: "/repo/.git" }),
    });
    await host.start();
    let commands = 0;
    const run = async (command: Record<string, unknown>) =>
      await host.execute(
        (parseClientMessage(
          JSON.stringify({
            type: "command",
            command: { id: `n-${++commands}`, ...command },
          }),
          "alice",
        ) as { command: Command }).command,
      );
    const added = await run({
      kind: "claim-add",
      text: "Number the options you give me.",
      reach: "inward",
    });
    const claimId = (added.result as { claimId: string }).claimId;
    // No orchestrator is configured here, so nothing can be sent.
    assertEquals(host.claims().summary.canSend, false);

    // A session started now is given the claim; one typed message in it
    // that repeats the claim is counted as said again to an agent told it.
    const started = await run({
      kind: "start",
      trustDirectory: true,
      cwd,
      prompt: "I told you already: number the options you give me, always.",
    });
    assertEquals(started.status, "succeeded", JSON.stringify(started));
    const extract = await run({ kind: "claims-run", run: "extract" });
    assertEquals(extract.status, "succeeded", JSON.stringify(extract));
    const call = driver.calls.findLast((call) =>
      call.method === "startSession"
    )!;
    driver.emit(call.id, {
      type: "result",
      subtype: "success",
      result: JSON.stringify({
        items: [{
          message: 1,
          type: "evidence",
          claim: claimId,
          stance: "for",
          quote: "number the options you give me, always",
        }],
      }),
    });
    await host.claimsEngine.settled();
    const claim = host.claims().claims.find((claim) => claim.id === claimId)!;
    assertEquals(claim.sources.map((source) => source.told), [false, true]);

    // A class that is not one is refused at the door.
    await assertRejects(() =>
      run({
        kind: "claim-update",
        claimId,
        action: "set-aside",
        class: "bogus",
      })
    );
    const aside = await run({
      kind: "claim-update",
      claimId,
      action: "set-aside",
      class: "feature",
    });
    assertEquals(aside.status, "succeeded", JSON.stringify(aside));
    assertEquals(host.claims().summary.aside, 1);
    assertEquals(host.claims().summary.active, 0);
    const back = await run({
      kind: "claim-update",
      claimId,
      action: "reclaim",
    });
    assertEquals(back.status, "succeeded", JSON.stringify(back));
    assertEquals(host.claims().summary.aside, 0);
    // Back as a proposal, held: not told again until he affirms it.
    assertEquals(host.claims().summary.active, 0);
    await host.stop();
  } finally {
    Deno.removeSync(cwd, { recursive: true });
    Deno.removeSync(dataDir, { recursive: true });
  }
});
