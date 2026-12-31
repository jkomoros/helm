import { assert, assertEquals, assertThrows } from "@std/assert";
import {
  bool,
  dict,
  flag,
  int,
  lenient,
  list,
  notFromSender,
  nullable,
  object,
  oneOf,
  optional,
  positive,
  SchemaError,
  text,
  trueOrAbsent,
  undefinedOr,
} from "../src/schema.ts";
import {
  COMMAND_KINDS,
  MESSAGE_SCHEMAS,
  parseClientMessage,
} from "../src/web/protocol.ts";
import type { Command } from "../src/host/types.ts";

const tiny = "aGk="; // "hi"

function command(body: Record<string, unknown>): Command {
  const message = parseClientMessage(
    JSON.stringify({ type: "command", command: { id: "c1", ...body } }),
    "alice",
  );
  assert(message.type === "command");
  return message.command;
}

function refused(body: Record<string, unknown>, says?: string): void {
  assertThrows(() => command(body), SchemaError, says);
}

// --- The checker's parts -------------------------------------------------

Deno.test("text takes a bounded string and names the path it refuses", () => {
  assertEquals(text(3).parse("abc", "x"), "abc");
  assertThrows(
    () => text(3).parse("abcd", "a.b"),
    SchemaError,
    "a.b must be a string of at most 3 characters",
  );
  assertThrows(() => text().parse(5, "x"), SchemaError);
  assertThrows(() => text(9, { nonEmpty: true }).parse("", "id"), SchemaError);
});

Deno.test("int, positive and bool refuse what they are not", () => {
  assertEquals(int().parse(0, "n"), 0);
  assertThrows(() => int().parse(-1, "n"), SchemaError);
  assertThrows(() => int().parse(1.5, "n"), SchemaError);
  assertThrows(() => int({ min: 1, max: 3 }).parse(4, "n"), SchemaError);
  assertEquals(positive.parse(0.5, "t"), 0.5);
  assertThrows(() => positive.parse(0, "t"), SchemaError);
  assertThrows(() => positive.parse(Infinity, "t"), SchemaError);
  assertEquals(bool.parse(false, "b"), false);
  assertThrows(() => bool.parse("true", "b"), SchemaError);
});

Deno.test("flag and trueOrAbsent coerce; lenient drops; oneOf picks", () => {
  assertEquals(flag.parse("yes", "f"), false);
  assertEquals(flag.parse(true, "f"), true);
  assertEquals(trueOrAbsent.parse(1, "f"), undefined);
  assertEquals(trueOrAbsent.parse(true, "f"), true);
  assertEquals(lenient(bool).parse("no", "g"), undefined);
  assertEquals(oneOf(["a", "b"]).parse("b", "o"), "b");
  assertThrows(() => oneOf(["a", "b"]).parse("c", "o"), SchemaError, "a, b");
});

Deno.test("optional, undefinedOr, nullable and notFromSender", () => {
  assertEquals(optional(text()).parse(null, "o"), undefined);
  assertThrows(() => undefinedOr(text()).parse(null, "o"), SchemaError);
  assertEquals(undefinedOr(text()).parse(undefined, "o"), undefined);
  assertEquals(nullable(text()).parse(null, "n"), null);
  assertThrows(() => nullable(text()).parse(undefined, "n"), SchemaError);
  assertEquals(notFromSender.parse("anything", "x"), undefined);
});

Deno.test("list and dict bound their size and name each item's path", () => {
  assertEquals(list(int(), 2).parse([1, 2], "l"), [1, 2]);
  assertThrows(() => list(int(), 2).parse([1, 2, 3], "l"), SchemaError);
  assertThrows(() => list(int(), 9).parse([1, "x"], "l"), SchemaError, "l[1]");
  assertEquals(dict(text()).parse({ a: "b" }, "d"), { a: "b" });
  assertThrows(() => dict(text()).parse({ a: 1 }, "d"), SchemaError, "d.a");
});

Deno.test("object keeps only its fields and leaves undefined ones out", () => {
  const schema = object<{ a: string; b?: number }>({
    a: text(),
    b: optional(int()),
  });
  assertEquals(schema.parse({ a: "x", b: null, extra: 1 }, ""), { a: "x" });
  assertThrows(() => schema.parse([], "o"), SchemaError, "o must be an object");
  assertThrows(() => schema.parse({ a: 1 }, "o"), SchemaError, "o.a");
});

// --- Every command and message has a schema -------------------------------

/**
 * A valid command of every kind. Typed over every kind, so a command added
 * to `Command` without a sample here does not compile, and every schema is
 * shown to take at least one real command.
 */
const SAMPLES: { [K in Command["kind"]]: Record<string, unknown> } = {
  "start": { cwd: "/tmp", prompt: "hi" },
  "start-team": {}, // refused: only helm builds one (below)
  "spare-offer": {
    action: "start",
    profile: "p1",
    window: "five_hour",
    items: [{ id: "d1", keepGoing: true }],
  },
  "team": { teamId: "t1", action: "stop" },
  "set-pin": { sessionId: "s", pinned: true, until: null },
  "set-deadline": { sessionId: "s", at: null },
  "save-template": { template: { name: "n" } },
  "accept-suggestion": { suggestionId: "x" },
  "dismiss-suggestion": { suggestionId: "x" },
  "suggest-templates": {},
  "save-dream": { fields: { title: "t" } },
  "set-spare-auto": { on: true },
  "spend-spare": { profile: "p1" },
  "remove-allow-rule": { ruleId: "r" },
  "route": { text: "news", files: ["a.png"] },
  "rank-dreams": { order: ["a", "b"] },
  "delete-template": { templateId: "t" },
  "rescue-checkout": {},
  "update-cli": { provider: "claude" },
  "check-profile": { profile: "p1" },
  "use-reset": { profile: "p1", offerId: null, key: "k1" },
  "resume-limit-queue": { profile: "p1" },
  "set-profile-paused": { profile: "p1", paused: true },
  "set-repo-worktree": { repoRoot: "/r", worktree: false },
  "set-repo-kind": { repoRoot: "/r", repoKind: "notes" },
  "set-session-kind": { sessionId: "s", sessionKind: "question" },
  "set-quiet": { until: null },
  "set-keep-awake": { on: false },
  "set-instance": { name: "work", mark: null, color: "#3a7be0" },
  "red-ci": { repo: "acme/app", action: "fix" },
  "idle-sweep": { action: "undo", target: "s1" },
  "prompt": { sessionId: "s", text: "hi" },
  "feedback": { text: "hi" },
  "interrupt": { sessionId: "s" },
  "rename": { sessionId: "s", title: "t" },
  "set-mode": { sessionId: "s", mode: "default" },
  "set-model": { sessionId: "s", model: "m" },
  "archive": { sessionId: "s", archived: true },
  "detach-session": { sessionId: "s" },
  "redirect-burn": { sessionId: "s" },
  "refill-bus-budget": { sessionId: "s" },
  "answer-burn": { sessionId: "s", throttle: true },
  "vet-bus-message": { sessionId: "s", messageId: "m", allow: true },
  "move": { sessionId: "s" },
  "set-group": { sessionId: "s", group: null },
  "set-read": { sessionId: "s", state: "done" },
  "awaiting-reply": { sessionId: "s", seq: 4, why: "dismissed" },
  "visit": { sessionId: "s" },
  "set-parked": { sessionId: "s", parked: true, minutes: 5 },
  "set-private": { sessionId: "s", private: true },
  "wait": { sessionId: "s", action: "wake" },
  "set-machine": { sessionId: "s", machine: "m", allowed: true },
  "set-browser": { sessionId: "s", allowed: false },
  "clear-subagents": { sessionId: "s", ids: ["a"], cleared: true },
  "message-subagent": { sessionId: "s", subagentId: "a", text: "t" },
  "stop-subagent": { sessionId: "s", subagentId: "a" },
  "promote-subagent": { sessionId: "s", subagentId: "a" },
  "answer-held-act": {
    sessionId: "s",
    heldActId: "h",
    digest: "d",
    decision: "allow",
  },
  "panel-send": { sessionId: "s", panelId: "p", data: "{}" },
  "panel-close": { sessionId: "s", panelId: "p" },
  "home-reopen": { repo: "/r" },
  "answer-overage": { sessionId: "s", decision: "deny" },
  "dismiss-archive-request": { sessionId: "s" },
  "handoff": { sessionId: "s" },
  "apply-config": { sessionId: "s", proposal: "p", now: true },
  "mark-message": { sessionId: "s", label: "plan", seq: 3 },
  "decide": { sessionId: "s", mark: 1, verdict: "approve" },
  "dismiss-mark": { sessionId: "s", mark: 1, dismissed: true },
  "ack-answer": { sessionId: "s", answer: 2 },
  "keep": { sessionId: "s", text: "t" },
  "unkeep": { sessionId: "s", keeper: 1 },
  "allow-land": { sessionId: "s", repo: "acme/app", number: 12, allow: true },
  "settle-assumption": { sessionId: "s", assumption: "a1", verdict: "lock" },
  "set-goal": { sessionId: "s", text: "g" },
  "claim-add": { text: "c" },
  "claim-update": { claimId: "c", action: "confirm" },
  "claim-answer": { questionId: "q" },
  "claim-reopen": { questionId: "q" },
  "claim-link": { linkId: 1, state: "confirmed" },
  "claim-context": { target: { kind: "claim", id: "c" }, text: "t" },
  "claim-wording": { wordingId: 1, approve: true },
  "claim-proposal": { proposalId: 1, accept: false },
  "claim-resolve": { resolutionId: 1 },
  "claims-gardener": { on: true },
  "claims-import": {},
  "claims-run": { run: "garden" },
};

Deno.test("every command kind has a schema, and takes a valid command", () => {
  assertEquals(
    [...COMMAND_KINDS].sort(),
    Object.keys(SAMPLES).sort(),
  );
  for (const kind of COMMAND_KINDS) {
    if (kind === "start-team") continue;
    const parsed = command({ kind, ...SAMPLES[kind] });
    assertEquals(parsed.kind, kind);
    assertEquals(parsed.id, "c1");
    assertEquals(parsed.issuedBy, "alice");
  }
});

Deno.test("commands the page sends that the old parser refused", () => {
  // Added in #103 and #104 without a case in the parser: the page's button
  // came back "unknown command kind".
  for (const kind of ["team", "set-pin", "set-deadline", "spare-offer"]) {
    assertEquals(command({ kind, ...SAMPLES[kind as "team"] }).kind, kind);
  }
  refused({ kind: "team", teamId: "t", action: "explode" });
  refused({ kind: "set-pin", sessionId: "s", pinned: "yes" });
  refused({ kind: "set-deadline", sessionId: "s", at: -5 });
  refused({ kind: "spare-offer", action: "start", profile: "p", window: "1d" });
});

Deno.test("every other message type has a schema", () => {
  const samples: Record<keyof typeof MESSAGE_SCHEMAS, object> = {
    "open": { sessionId: "s", afterSeq: 4 },
    "close": {},
    "older": { sessionId: "s", beforeSeq: 9 },
    "panel-check": { panelId: "p", page: "docs/two.html" },
    "overview": { sessionId: "s" },
    "details": { sessionId: "s" },
    "artifacts": { sessionId: "s" },
    "answers": { sessionId: "s", before: 12 },
    "landing": { sessionId: "s", fresh: true },
    "burn": {},
    "indicator-key": {},
    "approve-update": { commit: "abc", approved: true },
    "fix-update": { commit: "abc" },
    "restart-helm": {},
    "claims": {},
    "directory": { cwd: "/tmp" },
    "choose-folder": {},
    "ping": {},
    "front": {},
    "touch-icon": { key: "k", png: "iVBORw0KGgo=" },
  };
  for (const [type, body] of Object.entries(samples)) {
    const parsed = parseClientMessage(JSON.stringify({ type, ...body }), "a");
    assertEquals(parsed.type, type);
  }
  assertEquals(
    parseClientMessage('{"type":"details","sessionId":"s"}', "a"),
    { type: "details", sessionId: "s", fresh: false },
  );
});

// --- What is refused, and what is kept from a page --------------------------

Deno.test("unknown types and kinds, and bad envelopes, are refused", () => {
  assertThrows(
    () => parseClientMessage('{"type":"nope"}', "a"),
    SchemaError,
    "unknown message type",
  );
  assertThrows(
    () => parseClientMessage('{"type":"toString"}', "a"),
    SchemaError,
    "unknown message type",
  );
  assertThrows(() => parseClientMessage("[]", "a"), SchemaError);
  assertThrows(() => parseClientMessage("{", "a"), SyntaxError);
  refused({ kind: "nope" }, "unknown command kind");
  refused({ kind: "start-team", title: "t" }, "not sent by a page");
  refused({ kind: "constructor" }, "unknown command kind");
  assertThrows(
    () =>
      parseClientMessage(
        JSON.stringify({ type: "command", command: { id: "", kind: "visit" } }),
        "a",
      ),
    SchemaError,
    "command.id",
  );
  refused({ kind: "visit", sessionId: "x".repeat(101) }, "sessionId");
});

Deno.test("the server says who issued a command, never the page", () => {
  const parsed = command({
    kind: "visit",
    sessionId: "s",
    issuedBy: "mallory",
  });
  assertEquals(parsed, {
    id: "c1",
    kind: "visit",
    sessionId: "s",
    issuedBy: "alice",
  });
});

Deno.test("start drops fields only helm sets, and unknown ones", () => {
  const parsed = command({
    kind: "start",
    cwd: "/tmp",
    prompt: "hi",
    pin: { until: null },
    deadline: 5,
    teamId: "t",
    surprise: true,
    trustDirectory: "yes",
  });
  assertEquals(parsed, {
    id: "c1",
    issuedBy: "alice",
    kind: "start",
    cwd: "/tmp",
    prompt: "hi",
    trustDirectory: false,
    useReserve: false,
    makesTemplates: false,
  });
  refused({ kind: "start", cwd: "/tmp", prompt: "hi", sandbox: "yes" });
  refused({ kind: "start", cwd: "/tmp", prompt: "hi", provider: "nope" });
});

Deno.test("attached files must be base64 and small enough together", () => {
  const ok = command({
    kind: "feedback",
    text: "t",
    files: [{ name: "a", data: tiny }],
  });
  assert(ok.kind === "feedback");
  assertEquals(ok.files, [{ name: "a", data: tiny }]);
  refused({ kind: "feedback", text: "t", files: [{ name: "a", data: "%%" }] });
  const big = "A".repeat(15 * 1024 * 1024);
  refused(
    {
      kind: "feedback",
      text: "t",
      files: [{ name: "a", data: big }, { name: "b", data: big }],
    },
    "bytes",
  );
});

Deno.test("prompt keeps its options only as the page means them", () => {
  const parsed = command({
    kind: "prompt",
    sessionId: "s",
    text: "hi",
    quick: "yes",
    flagged: true,
    guessed: "maybe",
    comments: [{ quote: "q" }, { mark: 2, quote: "r", text: "why" }],
  });
  assertEquals(parsed, {
    id: "c1",
    issuedBy: "alice",
    kind: "prompt",
    sessionId: "s",
    text: "hi",
    flagged: true,
    comments: [{ quote: "q", text: "" }, { mark: 2, quote: "r", text: "why" }],
  });
  refused({
    kind: "prompt",
    sessionId: "s",
    text: "hi",
    comments: [{ mark: 0, quote: "q" }],
  });
});

Deno.test("commands whose fields depend on each other", () => {
  assertEquals(
    command({ kind: "mark-message", sessionId: "s", label: "l", op: "unmark" }),
    {
      id: "c1",
      issuedBy: "alice",
      kind: "mark-message",
      sessionId: "s",
      label: "l",
      op: "unmark",
    },
  );
  refused({ kind: "mark-message", sessionId: "s", label: "l" }, "seq");
  refused({ kind: "set-parked", sessionId: "s", parked: false, minutes: 5 });
  refused({ kind: "set-parked", sessionId: "s", parked: true, minutes: 0 });
  refused({ kind: "set-parked", sessionId: "s", parked: true, minutes: null });
  const added = command({
    kind: "claim-link",
    add: { from: "a", type: "refines", target: "b" },
    linkId: 4,
  });
  assertEquals(added, {
    id: "c1",
    issuedBy: "alice",
    kind: "claim-link",
    add: { from: "a", type: "refines", target: "b" },
  });
  refused({ kind: "claim-link", add: { from: "a", type: "?", target: "b" } });
  refused({ kind: "claim-link", linkId: 1, state: "maybe" });
  const blank = command({ kind: "interrupt", sessionId: "s", text: "  " });
  assertEquals("text" in blank, false);
});

Deno.test("panel data must be JSON; allow rules default their directory", () => {
  refused({ kind: "panel-send", sessionId: "s", panelId: "p", data: "{" });
  const parsed = command({
    kind: "answer-held-act",
    sessionId: "s",
    heldActId: "h",
    digest: "d",
    decision: "allow",
    answers: { "Which?": "A" },
    allowRule: { prefix: "git status" },
  });
  assert(parsed.kind === "answer-held-act");
  assertEquals(parsed.allowRule, { prefix: "git status", directory: null });
  assertEquals(parsed.answers, { "Which?": "A" });
  refused({
    kind: "answer-held-act",
    sessionId: "s",
    heldActId: "h",
    digest: "d",
    decision: "allow",
    answers: { q: 1 },
  });
});
