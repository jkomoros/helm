import { assertEquals, assertThrows } from "@std/assert";
import { Folds } from "../src/host/folds.ts";
import { DELTA_KIND } from "../src/host/normalize.ts";
import { type NewEvent, Store } from "../src/host/store.ts";

function makeStore(checkFolds = true): Store {
  const store = new Store(":memory:", () => new Date(), { checkFolds });
  store.createSession({
    id: "s1",
    provider: "claude",
    title: "s1",
    cwd: "/tmp/s1",
    repoRoot: "/tmp/s1",
    profile: "~/.claude",
    mode: "auto",
    sandbox: true,
    sandboxWritePaths: [],
  });
  return store;
}

/** Deterministic PRNG (Mulberry32) so property runs are reproducible. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

Deno.test("Folds refuses any FoldDef subscribing to streaming deltas", () => {
  assertThrows(
    () =>
      new Folds(null, [
        {
          name: "bad",
          kinds: new Set([DELTA_KIND]),
          fromLog: () => ({
            kinds: new Set([DELTA_KIND]),
            apply: () => false,
            view: () => null,
          }),
        },
      ]),
    Error,
    DELTA_KIND,
  );
});

Deno.test("property: attention, bus vets, undelivered bus, and burn folds match SQL oracle", () => {
  const RUNS = 40;
  const STEPS = 50;
  const ids = ["m1", "m2", "m3", "m4", "m5"];
  const allowValues: unknown[] = [
    true,
    false,
    null,
    undefined,
    0,
    1,
    "",
    "0",
    "1",
    "no",
  ];
  const deliveries = ["prompt", "logged", "wait", "other"];

  for (let seed = 1; seed <= RUNS; seed++) {
    const rand = rng(seed * 7919);
    const pick = <T>(arr: readonly T[]): T =>
      arr[Math.floor(rand() * arr.length)];
    const store = makeStore(true);
    // Warm up every fold before appending so every single append tests incremental apply().
    store.attention("s1");
    store.busVetsOpen("s1");
    store.undeliveredBus("s1");
    store.busBurnState("s1");

    const markSeqs: number[] = [];

    for (let step = 0; step < STEPS; step++) {
      const roll = Math.floor(rand() * 14);
      let event: NewEvent | null = null;
      switch (roll) {
        case 0: // Provider assistant message (sometimes sub-agent or empty)
          event = {
            source: rand() < 0.85 ? "provider" : "helm",
            kind: "assistant",
            role: "assistant",
            text: rand() < 0.2 ? "" : `reply ${step}`,
            toolName: null,
            toolUseId: null,
            parentToolUseId: rand() < 0.25 ? "sub1" : null,
            native: rand() < 0.3
              ? {
                type: "assistant",
                message: {
                  content: [{ type: "text", text: `full reply ${step}` }],
                },
              }
              : { type: "assistant" },
          };
          break;
        case 1: // Streaming delta (must be ignored by folds and deleted later)
          event = {
            source: "provider",
            kind: DELTA_KIND,
            role: "assistant",
            text: `chunk ${step}`,
            toolName: null,
            toolUseId: null,
            parentToolUseId: null,
            native: { type: "delta" },
          };
          break;
        case 2:
          event = {
            source: "helm",
            kind: "helm.prompt",
            role: "user",
            text: `prompt ${step}`,
            toolName: null,
            toolUseId: null,
            parentToolUseId: null,
            native: {
              text: `prompt ${step}`,
              // Some answer an Approve card, by a seq that may stand.
              ...(rand() < 0.3 ? { answers: Math.floor(rand() * step) } : {}),
            },
          };
          break;
        case 3:
          event = {
            source: "helm",
            kind: "helm.waiting-on-user",
            role: "system",
            text: `wait ${step}`,
            toolName: null,
            toolUseId: null,
            parentToolUseId: null,
            native: {
              action: `do ${step}`,
              ...(rand() < 0.3
                ? { send: { to: "alice", via: "chat", message: "hi" } }
                : {}),
              ...(rand() < 0.4
                ? { approve: { act: pick(["merge A", "merge B", "deploy"]) } }
                : {}),
              ...(rand() < 0.3 ? { dream: "d1" } : {}),
              ...(rand() < 0.6 ? { stacks: true } : {}),
              ...(rand() < 0.1 ? { withdrawn: true } : {}),
            },
          };
          break;
        case 4: { // Mark (pitch, plan, or report; mark or unmark)
          const label = pick(["pitch", "plan", "report"]);
          const op = pick(["mark", "mark", "unmark"]);
          event = {
            source: "helm",
            kind: "helm.mark",
            role: "system",
            text: null,
            toolName: null,
            toolUseId: null,
            parentToolUseId: null,
            native: {
              label,
              op,
              origin: { kind: pick(["agent", "human"]) },
            },
          };
          break;
        }
        case 5: { // Mark dismissed
          const target = markSeqs.length > 0 && rand() < 0.8
            ? pick(markSeqs)
            : step;
          event = {
            source: "helm",
            kind: "helm.mark.dismissed",
            role: "system",
            text: null,
            toolName: null,
            toolUseId: null,
            parentToolUseId: null,
            native: { mark: target, dismissed: rand() < 0.5 },
          };
          break;
        }
        case 6:
          event = {
            source: "helm",
            kind: "helm.decided",
            role: "user",
            text: null,
            toolName: null,
            toolUseId: null,
            parentToolUseId: null,
            native: { verdict: "approve" },
          };
          break;
        case 7:
          event = {
            source: "helm",
            kind: "helm.lifecycle.changed",
            role: "system",
            text: `ci ${step}`,
            toolName: null,
            toolUseId: null,
            parentToolUseId: null,
            native: {
              stage: "CI",
              to: pick(["failed", "passing"]),
              ...(rand() < 0.3 ? { cleared: true } : {}),
            },
          };
          break;
        case 8:
          event = {
            source: "helm",
            kind: "helm.bus.received",
            role: "system",
            text: `msg ${step}`,
            toolName: null,
            toolUseId: null,
            parentToolUseId: null,
            native: {
              messageId: rand() < 0.9 ? pick(ids) : undefined,
              delivery: pick(deliveries),
            },
          };
          break;
        case 9:
          event = {
            source: "helm",
            kind: "helm.bus.vet",
            role: "system",
            text: null,
            toolName: null,
            toolUseId: null,
            parentToolUseId: null,
            native: { messageId: rand() < 0.9 ? pick(ids) : undefined },
          };
          break;
        case 10: {
          const allow = pick(allowValues);
          event = {
            source: "helm",
            kind: "helm.bus.vetted",
            role: "system",
            text: null,
            toolName: null,
            toolUseId: null,
            parentToolUseId: null,
            native: allow === undefined
              ? { messageId: pick(ids) }
              : { messageId: pick(ids), allow },
          };
          break;
        }
        case 11:
          event = {
            source: "helm",
            kind: "helm.bus.delivered",
            role: "system",
            text: null,
            toolName: null,
            toolUseId: null,
            parentToolUseId: null,
            native: { messageId: pick(ids) },
          };
          break;
        case 12:
          event = {
            source: "helm",
            kind: pick([
              "helm.bus.parked",
              "helm.bus.refilled",
              "helm.bus.burn",
              "helm.bus.burn-ok",
            ]),
            role: "system",
            text: null,
            toolName: null,
            toolUseId: null,
            parentToolUseId: null,
            native: { detail: `step ${step}`, reason: "burn" },
          };
          break;
        case 13:
          store.setSeen("s1", {
            ...(rand() < 0.5 ? { seenSeq: step } : {}),
            ...(rand() < 0.5 ? { doneSeq: step } : {}),
          });
          break;
      }
      if (event) {
        const rec = store.appendEvent("s1", event);
        if (event.kind === "helm.mark") markSeqs.push(rec.seq);
      }
      // Every read runs check-mode comparison against the SQL oracle.
      store.attention("s1");
      store.busVetsOpen("s1");
      store.undeliveredBus("s1");
      store.busBurnState("s1");
    }
    store.close();
  }
});

Deno.test("missing session attention returns undefined and refreshes once created", () => {
  const store = makeStore(true);
  assertEquals(store.attention("s2"), undefined);
  store.createSession({
    id: "s2",
    provider: "claude",
    title: "s2",
    cwd: "/tmp/s2",
    repoRoot: "/tmp/s2",
    profile: "~/.claude",
    mode: "auto",
    sandbox: true,
    sandboxWritePaths: [],
  });
  assertEquals(store.attention("s2")?.seenSeq, 0);
  store.close();
});
