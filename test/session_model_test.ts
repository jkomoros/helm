import { assertEquals } from "@std/assert";
import {
  archiveAsk,
  archiveHeld,
  DRAFT_FOLDED_ROWS,
  draftRows,
  fullModelId,
  nextAfterArchive,
  serviceAndModel,
} from "../src/client/session-model.ts";
import type { ModelDescription } from "../src/host/types.ts";

const models: ModelDescription[] = [{
  id: "opus",
  resolved: "claude-opus-5-5",
  label: "Opus 5.5",
  description: "",
  secondary: false,
  default: true,
}];

const name = (model: string | null, offered = models) =>
  serviceAndModel({ provider: "claude", model }, offered);

Deno.test("a session is named by its service and full model id", () => {
  assertEquals(name("claude-opus-5-5"), "claude-opus-5-5");
  // Chosen in helm by the short name the provider lists.
  assertEquals(name("opus"), "claude-opus-5-5");
});

Deno.test("a session's service is named even when its model id is not", () => {
  assertEquals(name("opus", []), "claude opus");
  assertEquals(name(null), "claude");
});

Deno.test("a Codex session is named by its service and the model it reported", () => {
  const codex = (model: string | null) =>
    serviceAndModel({ provider: "codex", model }, []);
  assertEquals(codex("gpt-6-astra"), "codex gpt-6-astra");
  assertEquals(codex(null), "codex");
});

Deno.test("an Antigravity session on a Gemini model is named just gemini", () => {
  const agy = (model: string | null) =>
    serviceAndModel({ provider: "antigravity", model }, []);
  assertEquals(agy("gemini-4-canary-preview"), "gemini");
  assertEquals(agy(null), "gemini");
  // A model of another family it offers keeps its service and id.
  assertEquals(agy("claude-sonnet-5-5"), "antigravity claude-sonnet-5-5");
  assertEquals(
    fullModelId({ model: "gemini-4-canary-preview" }, []),
    "gemini-4-canary-preview",
  );
});

Deno.test("the page offers a request to be archived only when it is the user's and the session rests", () => {
  const request = { reason: "done", at: "", to: "user" as const };
  const ask = (
    changes: Partial<Parameters<typeof archiveAsk>[0]> = {},
  ) =>
    archiveAsk({
      archived: false,
      archiveRequest: request,
      status: "idle",
      ...changes,
    });
  assertEquals(ask(), "done");
  assertEquals(ask({ status: "error" }), "done");
  assertEquals(ask({ status: "working" }), null);
  assertEquals(ask({ status: "waiting" }), null);
  assertEquals(ask({ status: "listening" }), null);
  assertEquals(ask({ archived: true }), null);
  assertEquals(ask({ archiveRequest: null }), null);
  assertEquals(ask({ archiveRequest: { ...request, to: "parent" } }), null);
});

Deno.test("archiving the open session moves to the next row, else the one above", () => {
  const order = ["a", "b", "c"];
  // In the middle: the one below.
  assertEquals(nextAfterArchive(order, "b"), "c");
  assertEquals(nextAfterArchive(order, "a"), "b");
  // The last: the one above.
  assertEquals(nextAfterArchive(order, "c"), "b");
  // The only one: nothing left, the empty view.
  assertEquals(nextAfterArchive(["a"], "a"), null);
  assertEquals(nextAfterArchive([], "a"), null);
  // Not in view (under a folded row): no neighbours, the empty view.
  assertEquals(nextAfterArchive(order, "x"), null);
  // Listed twice (the same session in two places): never itself.
  assertEquals(nextAfterArchive(["a", "b", "a"], "a"), "b");
  assertEquals(nextAfterArchive(["b", "a", "a"], "a"), "b");
});

Deno.test("archiveHeld says why helm held a request, or nothing", () => {
  const send = { to: "bob", via: "chat", message: "hi" };
  assertEquals(
    archiveHeld({ archiveRequest: null, asks: false }),
    undefined,
  );
  const red = archiveHeld({
    archiveRequest: { reason: "x", at: "", to: "user", refused: "#7 red" },
    asks: false,
  });
  assertEquals(red?.includes("#7 red"), true);
  const draft = archiveHeld({
    archiveRequest: { reason: "x", at: "", to: "user" },
    asks: true,
    awaits: { kind: "action", action: "Send bob", send },
  });
  assertEquals(draft?.includes("to bob on chat"), true);
  // Sent: no longer asks, so nothing holds it.
  assertEquals(
    archiveHeld({
      archiveRequest: { reason: "x", at: "", to: "user" },
      asks: false,
      awaits: { kind: "action", action: "Send bob", send },
    }),
    undefined,
  );
});

Deno.test("draftRows sizes a draft to show whole, folding long ones", () => {
  assertEquals(draftRows("hi"), 3);
  assertEquals(draftRows("a\nb\nc\nd"), 4);
  assertEquals(draftRows("x".repeat(150)), 3);
  assertEquals(draftRows("x".repeat(300)), 5);
  assertEquals(
    draftRows(Array(20).fill("- a point").join("\n")) > DRAFT_FOLDED_ROWS,
    true,
  );
});
