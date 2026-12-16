import { assertEquals } from "@std/assert";
import {
  diffLines,
  heldButtons,
  heldTitle,
  heldView,
  mcpName,
  needsLabel,
  needsText,
  otherInput,
  patchLines,
  questionAnswers,
  questionDrafts,
  questionKey,
  questionState,
  questionSummary,
  sessionNeeds,
  valueTree,
} from "../src/client/held-model.ts";

const act = (toolName: string, input: Record<string, unknown>) => ({
  toolName,
  input,
});

Deno.test("a line diff keeps every line of both texts, in order", () => {
  assertEquals(diffLines("a\nb\nc\nd", "a\nB\nc\nd\ne"), [
    { op: "=", text: "a" },
    { op: "-", text: "b" },
    { op: "+", text: "B" },
    { op: "=", text: "c" },
    { op: "=", text: "d" },
    { op: "+", text: "e" },
  ]);
  assertEquals(diffLines("", "x\ny"), [
    { op: "+", text: "x" },
    { op: "+", text: "y" },
  ]);
  assertEquals(diffLines("same", "same"), [{ op: "=", text: "same" }]);
  // Whatever the diff, the old text is its kept and removed lines, and the
  // new text its kept and added lines.
  const before = "1\n2\n3\n4\n5\n6";
  const after = "0\n2\n4\n3\n5\n7\n6";
  const diff = diffLines(before, after);
  assertEquals(
    diff.filter((l) => l.op !== "+").map((l) => l.text).join("\n"),
    before,
  );
  assertEquals(
    diff.filter((l) => l.op !== "-").map((l) => l.text).join("\n"),
    after,
  );
});

Deno.test("a unified diff is read line by line, nothing dropped", () => {
  assertEquals(
    patchLines(
      "--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n keep\n-old\n+new\n\\ No newline\n",
    ),
    [
      { op: "~", text: "--- a/x" },
      { op: "~", text: "+++ b/x" },
      { op: "@", text: "@@ -1,2 +1,2 @@" },
      { op: "=", text: "keep" },
      { op: "-", text: "old" },
      { op: "+", text: "new" },
      { op: "~", text: "\\ No newline" },
    ],
  );
});

Deno.test("a value becomes a key/value tree with nothing left out", () => {
  assertEquals(valueTree("x", { a: "one", b: [1, true], c: {}, d: null }), {
    key: "x",
    kind: "group",
    empty: "{}",
    children: [
      { key: "a", kind: "value", text: "one", multiline: false },
      {
        key: "b",
        kind: "group",
        empty: "[]",
        children: [
          { key: "1", kind: "value", text: "1", multiline: false },
          { key: "2", kind: "value", text: "true", multiline: false },
        ],
      },
      { key: "c", kind: "group", children: [], empty: "{}" },
      { key: "d", kind: "value", text: "null", multiline: false },
    ],
  });
  assertEquals(otherInput({ a: 1, b: "x\ny" }, ["a"]), [
    { key: "b", kind: "value", text: "x\ny", multiline: true },
  ]);
});

Deno.test("a Bash call is a command, its other keys shown beside it", () => {
  const bash = act("Bash", {
    command: "npm test",
    description: "Run the tests",
    timeout: 60000,
  });
  const view = heldView(bash);
  assertEquals(view.kind, "command");
  assertEquals(otherInput(bash.input, view.shown).map((n) => n.key), [
    "timeout",
  ]);
  assertEquals(heldButtons(bash), { allow: "Run command", deny: "Deny" });
  assertEquals(needsLabel(bash), { text: "run", code: "npm test" });
});

Deno.test("Codex's command shows its directory, reason and network host", () => {
  const shell = act("Shell", {
    command: "curl example.com",
    cwd: "/work",
    reason: "needs the network",
    networkApprovalContext: { host: "example.com", protocol: "https" },
    proposedExecpolicyAmendment: ["curl"],
  });
  const view = heldView(shell);
  assertEquals(view.kind === "command" && view.cwd, "/work");
  assertEquals(
    view.kind === "command" && view.description,
    "needs the network",
  );
  assertEquals(view.kind === "command" && view.network, "example.com (https)");
  // An amendment helm never applies is still shown.
  assertEquals(otherInput(shell.input, view.shown).map((n) => n.key), [
    "proposedExecpolicyAmendment",
  ]);
});

Deno.test("a key that is not the type a kind draws is still shown", () => {
  const bash = act("Bash", { command: "ls", cwd: 7 });
  const view = heldView(bash);
  assertEquals(otherInput(bash.input, view.shown).map((n) => n.key), ["cwd"]);
});

Deno.test("Claude's edits and Codex's changes are diffs per file", () => {
  const edit = act("Edit", {
    file_path: "/r/src/app.ts",
    old_string: "a\nb",
    new_string: "a\nc",
    replace_all: true,
  });
  const view = heldView(edit);
  assertEquals(view.kind, "edit");
  if (view.kind !== "edit") return;
  assertEquals(view.files[0].lines, [
    { op: "=", text: "a" },
    { op: "-", text: "b" },
    { op: "+", text: "c" },
  ]);
  assertEquals(otherInput(edit.input, view.shown).map((n) => n.key), [
    "replace_all",
  ]);
  assertEquals(needsLabel(edit), { text: "edit", code: "app.ts" });
  assertEquals(heldButtons(edit).allow, "Apply edit");

  const multi = heldView(act("MultiEdit", {
    file_path: "/r/x.ts",
    edits: [
      { old_string: "1", new_string: "2" },
      { old_string: "3", new_string: "4", replace_all: true },
    ],
  }));
  assertEquals(multi.kind === "edit" && multi.files.length, 2);
  assertEquals(
    multi.kind === "edit" && multi.files[1].extra.map((n) => n.key),
    ["replace_all"],
  );

  const codex = act("Edit", {
    changes: [
      {
        path: "/w/a.ts",
        kind: { type: "update", move_path: null },
        diff: "@@ -1 +1 @@\n-x\n+y",
      },
      { path: "/w/new.ts", kind: { type: "add" }, diff: "hello\nworld" },
    ],
    grantRoot: "/w",
  });
  const changes = heldView(codex);
  assertEquals(changes.kind, "edit");
  if (changes.kind !== "edit") return;
  assertEquals(changes.files[0].patch?.map((l) => l.op), ["@", "-", "+"]);
  assertEquals(changes.files[1].change, "add");
  assertEquals(changes.files[1].lines?.map((l) => l.op), ["+", "+"]);
  assertEquals(otherInput(codex.input, changes.shown).map((n) => n.key), [
    "grantRoot",
  ]);
  assertEquals(needsLabel(codex), { text: "edit 2 files" });
  assertEquals(heldButtons(codex).allow, "Apply edits");

  const legacy = heldView(act("Edit", {
    fileChanges: { "/w/b.ts": { type: "delete", content: "gone" } },
  }));
  assertEquals(legacy.kind === "edit" && legacy.files[0].change, "delete");
  assertEquals(legacy.kind === "edit" && legacy.files[0].lines, [
    { op: "-", text: "gone" },
  ]);
});

Deno.test("each other kind has its own drawing, label and buttons", () => {
  const write = act("Write", { file_path: "/r/notes.md", content: "x" });
  assertEquals(heldView(write).kind, "write");
  assertEquals(needsLabel(write), { text: "write", code: "notes.md" });

  const read = act("Read", { file_path: "/etc/hosts", limit: 10 });
  assertEquals(heldView(read).kind, "lookup");
  assertEquals(needsLabel(read), { text: "read", code: "hosts" });
  const fetch = act("WebFetch", { url: "https://x.dev/a", prompt: "sum" });
  assertEquals(heldButtons(fetch).allow, "Fetch");
  assertEquals(heldTitle(fetch), "Use the web");

  const plan = act("ExitPlanMode", { plan: "# Plan\n- a" });
  assertEquals(heldView(plan).kind, "plan");
  assertEquals(heldButtons(plan), {
    allow: "Approve plan",
    deny: "Keep planning",
  });
  assertEquals(needsLabel(plan), { text: "approve plan" });

  const ask = act("AskUserQuestion", {
    questions: [{
      question: "Which?",
      header: "Pick",
      multiSelect: true,
      options: [{ label: "A", description: "first", preview: "p" }],
      extra: 1,
    }],
  });
  const asked = heldView(ask);
  assertEquals(asked.kind, "questions");
  if (asked.kind === "questions") {
    assertEquals(asked.questions[0].multiSelect, true);
    assertEquals(asked.questions[0].options[0].extra.map((n) => n.key), [
      "preview",
    ]);
    assertEquals(asked.questions[0].extra.map((n) => n.key), ["extra"]);
  }
  assertEquals(needsLabel(ask), { text: "answer a question" });

  const permissions = act("Permissions", {
    cwd: "/w",
    reason: "needs it",
    permissions: {
      network: { enabled: true },
      fileSystem: { read: ["/a"], write: ["/b"] },
    },
  });
  const granted = heldView(permissions);
  assertEquals(granted.kind, "permissions");
  if (granted.kind === "permissions") {
    assertEquals([granted.network, granted.read, granted.write], [
      true,
      ["/a"],
      ["/b"],
    ]);
  }
  assertEquals(
    otherInput(permissions.input, granted.shown).map((n) => n.key),
    ["reason"],
  );
  assertEquals(heldButtons(permissions).allow, "Grant for this turn");
  // A part not drawn keeps the whole request in the tree.
  const odd = act("Permissions", {
    permissions: { fileSystem: { read: null, write: null, entries: [1] } },
  });
  assertEquals(
    otherInput(odd.input, heldView(odd).shown).map((n) => n.key),
    ["permissions"],
  );

  const elicit = act("MCP linear", {
    serverName: "linear",
    mode: "form",
    message: "Pick a team",
    requestedSchema: { type: "object" },
  });
  assertEquals(heldView(elicit).kind, "elicitation");
  assertEquals(heldTitle(elicit), "linear asks");
  assertEquals(needsLabel(elicit), { text: "answer linear" });

  const mcp = act("mcp__github__create_issue", { title: "x" });
  assertEquals(mcpName(mcp.toolName), {
    server: "github",
    tool: "create_issue",
  });
  assertEquals(heldButtons(mcp).allow, "Run tool");
  assertEquals(needsLabel(mcp), { text: "use", code: "github create_issue" });
  // An MCP tool draws none of its input itself: all of it goes in the tree.
  assertEquals(heldView(mcp).shown, []);

  const unknown = act("Frobnicate", { level: 3 });
  assertEquals(heldButtons(unknown), { allow: "Allow once", deny: "Deny" });
  assertEquals(heldTitle(unknown), "Permission needed: Frobnicate");
});

Deno.test("the rail names the first act, and how many more wait", () => {
  assertEquals(sessionNeeds([]), null);
  const needs = sessionNeeds([
    act("Bash", { command: "npm test\nnpm run lint" }),
    act("ExitPlanMode", { plan: "p" }),
  ]);
  assertEquals(needs, { text: "run", code: "npm test…", more: 1 });
  assertEquals(needsText(needs!), "Needs you: run npm test… (+1 more)");
  const long = needsLabel(act("Bash", { command: "x".repeat(100) }));
  assertEquals(long.code?.length, 61);
});

Deno.test("questions can be answered, asked about or left, one by one", () => {
  const view = heldView({
    toolName: "AskUserQuestion",
    input: {
      questions: [
        { question: "Color?", options: [{ label: "Red" }, { label: "Blue" }] },
        {
          question: "Sizes?",
          multiSelect: true,
          options: [{ label: "S" }, { label: "M" }],
        },
        { question: "Name?", options: [{ label: "x" }] },
        { question: "Tone?", options: [{ label: "dry" }] },
      ],
    },
  });
  if (view.kind !== "questions") throw new Error("not questions");
  const drafts: Record<string, string | boolean> = {
    [questionKey.option("a", 0, "Blue")]: true,
    [questionKey.option("a", 1, "S")]: true,
    [questionKey.option("a", 1, "M")]: true,
    [questionKey.other("a", 1)]: " XL ",
    [questionKey.option("a", 2, "x")]: true,
    [questionKey.ask("a", 2)]: "what is it for?",
    // Another act's draft is not this one's.
    [questionKey.option("b", 3, "dry")]: true,
  };
  const entered = questionDrafts("a", view.questions, (key) => drafts[key]);
  assertEquals(entered.map(questionState), [
    "answered",
    "answered",
    "asking",
    "open",
  ]);
  const answers = questionAnswers(view.questions, entered);
  assertEquals(answers["Color?"], "Blue");
  assertEquals(answers["Sizes?"], "S, M, XL");
  assertEquals(
    answers["Name?"],
    "Not settled; leaning toward: x. The user asks about this question: " +
      '"what is it for?". Answer them, then ask this question again if you ' +
      "still need it.",
  );
  assertEquals(answers["Tone?"].startsWith("Not answered."), true);
  assertEquals(
    questionSummary(entered),
    "2 answered, 1 asked about, 1 left unanswered.",
  );
  assertEquals(questionSummary(entered.slice(0, 2)), "All answered.");
  assertEquals(questionSummary(entered.slice(0, 1)), "");
  assertEquals(
    questionSummary(entered.slice(3)),
    "1 left unanswered (the agent will use its judgment).",
  );
});

Deno.test("an agent's panel is drawn as a panel, titled by the agent", () => {
  const panel = act("helm.panel", { title: "Rank fixes", html: "<p>x</p>" });
  const view = heldView(panel);
  assertEquals(view.kind, "panel");
  assertEquals(view.shown, ["title", "html"]);
  assertEquals(heldTitle(panel), "Rank fixes");
  assertEquals(heldButtons(panel), { allow: "Send", deny: "Close" });
  assertEquals(needsLabel(panel), { text: "use panel", code: "Rank fixes" });
});
