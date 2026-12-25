import { assert, assertEquals } from "@std/assert";
import {
  afterPark,
  caughtUpNote,
  escape,
  ESCAPE_ORDER,
  type EscapeLayerName,
  helpGroups,
  isTyping,
  keycapText,
  type KeyPress,
  type KeyState,
  match,
  nextNeeding,
  nextQueue,
  renameResult,
  type Scope,
  SEQUENCE_MS,
  SHORTCUTS,
  step,
} from "../src/client/shortcuts.ts";

const press = (key: string, over: Partial<KeyPress> = {}): KeyPress => ({
  key,
  code: /^[a-z]$/.test(key) ? `Key${key.toUpperCase()}` : "",
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  isComposing: false,
  repeat: false,
  ...over,
});

const state = (over: Partial<KeyState> = {}): KeyState => ({
  pending: null,
  typing: false,
  scopes: new Set<Scope>(["page", "session"]),
  now: 10_000,
  ...over,
});

Deno.test("single keys run their shortcut", () => {
  assertEquals(match(state(), press("j")), { run: "next-session" });
  assertEquals(match(state(), press("k")), { run: "previous-session" });
  assertEquals(match(state(), press("n")), { run: "next-needs" });
  assertEquals(match(state(), press("[")), { run: "history-back" });
  assertEquals(match(state(), press("]")), { run: "history-forward" });
  assertEquals(match(state(), press("[", { metaKey: true })), null);
  assertEquals(match(state(), press("u")), { run: "toggle-unread" });
  assertEquals(match(state(), press("b")), { run: "park" });
  assertEquals(match(state(), press("r")), { run: "reply" });
  assertEquals(match(state(), press("c")), { run: "new-session" });
  assertEquals(match(state(), press(".")), { run: "menu" });
  assertEquals(match(state(), press("e")), { run: "archive" });
  assertEquals(match(state(), press("z")), { run: "undo" });
  assertEquals(match(state(), press("?")), { run: "help" });
  assertEquals(match(state(), press("q")), { run: "quote" });
  assertEquals(match(state(), press("w")), null);
});

Deno.test("phase 3: the rest of the session's keys", () => {
  const runs = (key: string, over: Partial<KeyPress> = {}) =>
    match(state(), press(key, over));
  assertEquals(runs("t"), { run: "rename" });
  assertEquals(runs("v"), { run: "toggle-view" });
  assertEquals(runs("i"), { run: "details" });
  assertEquals(runs("m"), { run: "move" });
  assertEquals(runs(";"), { run: "fold" });
  assertEquals(runs("f"), { run: "feedback" });
  // Shifted letters are keys of their own: ⇧U is not u.
  assertEquals(runs("U", { code: "KeyU" }), null);
  assertEquals(runs("u"), { run: "toggle-unread" });
  assertEquals(runs("I", { code: "KeyI" }), null);
  assertEquals(runs("D", { code: "KeyD" }), { run: "mark-done" });
  assertEquals(runs("S", { code: "KeyS" }), { run: "stop" });
  assertEquals(runs("M", { code: "KeyM" }), { run: "sounds" });
  assertEquals(runs("ArrowRight"), { run: "unfold-row" });
  assertEquals(runs("ArrowLeft"), { run: "fold-row" });
  const after = (key: string) =>
    match(state({ pending: { key: "g", at: 10_000 } }), press(key));
  assertEquals(after("h"), { run: "go-orchestrator" });
  assertEquals(after("p"), { run: "go-parent" });
  assertEquals(after("u"), { run: "go-usage" });
  assertEquals(after("a"), { run: "go-archived" });
  // A held arrow does not repeat a fold.
  assertEquals(runs("ArrowRight", { repeat: true }), null);
});

Deno.test("the session's own keys wait for an open session", () => {
  const noSession = state({ scopes: new Set<Scope>(["page"]) });
  for (const key of ["t", "v", "i", "U", "I", "D", "S", "m", ";"]) {
    assertEquals(match(noSession, press(key)), null, key);
  }
  assertEquals(
    match({ ...noSession, pending: { key: "g", at: 10_000 } }, press("p")),
    null,
  );
  // The app's keys work anywhere.
  assertEquals(match(noSession, press("f")), { run: "feedback" });
  assertEquals(match(noSession, press("M")), { run: "sounds" });
  assertEquals(
    match({ ...noSession, pending: { key: "g", at: 10_000 } }, press("h")),
    { run: "go-orchestrator" },
  );
});

Deno.test("session keys need an open session", () => {
  const noSession = state({ scopes: new Set<Scope>(["page"]) });
  assertEquals(match(noSession, press("e")), null);
  assertEquals(match(noSession, press("r")), null);
  assertEquals(match(noSession, press("j")), { run: "next-session" });
  assertEquals(match(noSession, press("o", { code: "KeyO" })), {
    run: "open-row",
  });
  assertEquals(
    match({ ...noSession, pending: { key: "g", at: 10_000 } }, press("o")),
    null,
  );
});

Deno.test("nothing fires while typing but Esc", () => {
  const typing = state({ typing: true });
  for (const key of ["j", "e", "?", "g", ".", "Enter"]) {
    assertEquals(match(typing, press(key)), null, key);
  }
  assertEquals(match(typing, press("Escape")), { escape: true });
});

Deno.test("every key with Ctrl, Cmd or Alt goes to the browser", () => {
  for (const mod of ["ctrlKey", "metaKey", "altKey"] as const) {
    for (const key of ["j", "e", "?", "g", "Escape", "Enter"]) {
      assertEquals(match(state(), press(key, { [mod]: true })), null);
    }
  }
});

Deno.test("keys during IME composition are ignored", () => {
  assertEquals(match(state(), press("j", { isComposing: true })), null);
  assertEquals(match(state(), press("Escape", { isComposing: true })), null);
  assertEquals(match(state(), press("j", { keyCode: 229 })), null);
});

Deno.test("held keys repeat only j and k", () => {
  assertEquals(match(state(), press("j", { repeat: true })), {
    run: "next-session",
  });
  assertEquals(match(state(), press("e", { repeat: true })), null);
});

Deno.test("sequences complete, and cancel on an unknown key or timeout", () => {
  assertEquals(match(state(), press("g")), { pending: "g" });
  const pending = { key: "g", at: 10_000 };
  assertEquals(match(state({ pending }), press("c")), { run: "go-claims" });
  assertEquals(match(state({ pending }), press("n")), { run: "go-needs" });
  assertEquals(match(state({ pending }), press("l")), { run: "go-list" });
  assertEquals(match(state({ pending }), press("o")), { run: "go-overview" });
  assertEquals(match(state({ pending }), press("t")), { run: "go-chat" });
  // Not a second key of any sequence: cancelled, nothing runs.
  assertEquals(match(state({ pending }), press("q")), null);
  assertEquals(match(state({ pending }), press("e")), null);
  // Too late: the key is a key of its own again.
  const late = state({ pending, now: 10_000 + SEQUENCE_MS + 1 });
  assertEquals(match(late, press("c")), { run: "new-session" });
  assertEquals(match(state({ pending }), press("Escape")), { escape: true });
});

Deno.test("a layout without Latin letters uses the QWERTY place", () => {
  assertEquals(match(state(), press("о", { code: "KeyJ" })), {
    run: "next-session",
  });
  assertEquals(
    match(state({ pending: { key: "g", at: 10_000 } }), {
      ...press("с", { code: "KeyC" }),
    }),
    { run: "go-claims" },
  );
});

Deno.test("? matches whatever the layout's key for it", () => {
  // AZERTY types ? with Shift and the comma key.
  assertEquals(match(state(), press("?", { code: "KeyM" })), { run: "help" });
  assertEquals(match(state(), press("?", { code: "Comma" })), { run: "help" });
});

Deno.test("no two shortcuts share keys, and a sequence's first key is none", () => {
  // Claims' keys win over the page's while Next shows, so they are checked
  // apart: among themselves, and against every sequence's first key.
  const seen = new Map<string, string>();
  const claims = new Map<string, string>();
  for (const entry of SHORTCUTS) {
    if (entry.scope === "typing") continue;
    const keys = entry.keys.join(" ");
    const table = entry.scope === "claims" ? claims : seen;
    assert(!table.has(keys), `${entry.id} and ${table.get(keys)}: ${keys}`);
    table.set(keys, entry.id);
  }
  for (const entry of SHORTCUTS) {
    if (entry.keys.length < 2 || entry.scope === "typing") continue;
    assert(!claims.has(entry.keys[0]), `${entry.keys[0]} starts ${entry.id}`);
  }
  for (const entry of SHORTCUTS) {
    if (entry.keys.length < 2 || entry.scope === "typing") continue;
    assert(!seen.has(entry.keys[0]), `${entry.keys[0]} starts ${entry.id}`);
  }
});

Deno.test("every shortcut has a label and a group, and is in the doc", async () => {
  const doc = await Deno.readTextFile(
    new URL("../docs/keyboard-shortcuts.md", import.meta.url),
  );
  const ids = new Set<string>();
  for (const entry of SHORTCUTS) {
    assert(entry.label.length > 0, entry.id);
    assert(entry.group.length > 0, entry.id);
    assert(!ids.has(entry.id), `${entry.id} twice`);
    ids.add(entry.id);
    if (entry.scope === "typing") continue;
    // As the table names them (`g c`) or as a keycap shows them (`⇧U`).
    const keys = `\`${entry.keys.join(" ")}\``;
    const glyphs = `\`${keycapText(entry.id, true)}\``;
    assert(
      doc.includes(keys) || doc.includes(glyphs),
      `${keys} (${entry.id}) is not in the doc`,
    );
  }
});

Deno.test("help lists every shortcut once, in its group's order", () => {
  const groups = helpGroups();
  assertEquals(groups.map((each) => each.group), [
    "Getting around",
    "This session",
    "Claims",
    "Writing",
    "App",
  ]);
  assertEquals(
    groups.flatMap((each) => each.shortcuts.map((entry) => entry.id)).sort(),
    SHORTCUTS.map((entry) => entry.id).sort(),
  );
});

Deno.test("keycapText on a Mac and elsewhere", () => {
  assertEquals(keycapText("send", true), "⌘↵");
  assertEquals(keycapText("send", false), "Ctrl↵");
  assertEquals(keycapText("go-claims", true), "g c");
  assertEquals(keycapText("leave-box", false), "Esc");
  assertEquals(keycapText("mark-done", true), "⇧D");
  assertEquals(keycapText("park", true), "b");
  assertEquals(keycapText("unfold-row", false), "→");
  assertEquals(keycapText("go-orchestrator", false), "g h");
});

Deno.test("Esc closes the topmost open layer, one per press", () => {
  const open = new Set<EscapeLayerName>(["text-box", "subagent", "feedback"]);
  const closed: string[] = [];
  const layers = Object.fromEntries(
    ESCAPE_ORDER.map((name) => [name, {
      open: () => open.has(name),
      close: () => {
        open.delete(name);
        closed.push(name);
      },
    }]),
  ) as Parameters<typeof escape>[0];
  assert(escape(layers));
  assert(escape(layers));
  assert(escape(layers));
  assert(!escape(layers));
  // A modal closes even from its own box; then the box, then the panel.
  assertEquals(closed, ["feedback", "text-box", "subagent"]);
});

Deno.test("Esc's order puts overlays over boxes over panels", () => {
  const at = (name: EscapeLayerName) => ESCAPE_ORDER.indexOf(name);
  assert(at("help") < at("feedback"));
  assert(at("directory-dialog") < at("text-box"));
  assert(at("feedback") < at("text-box"));
  assert(at("text-box") < at("subagent"));
  assert(at("subagent") < at("details-rail"));
  assert(at("details-rail") < at("new-session"));
});

Deno.test("typing is text inputs, text areas, selects and editable text", () => {
  assert(isTyping({ tagName: "TEXTAREA" }));
  assert(isTyping({ tagName: "INPUT", type: "text" }));
  assert(isTyping({ tagName: "INPUT", type: "" }));
  assert(isTyping({ tagName: "INPUT", type: "search" }));
  assert(isTyping({ tagName: "SELECT" }));
  assert(isTyping({ tagName: "DIV", isContentEditable: true }));
  assert(!isTyping({ tagName: "INPUT", type: "checkbox" }));
  assert(!isTyping({ tagName: "INPUT", type: "radio" }));
  assert(!isTyping({ tagName: "BUTTON" }));
  assert(!isTyping({ tagName: "A" }));
  assert(!isTyping(null));
});

Deno.test("j and k step through the list and stop at its ends", () => {
  const order = ["a", "b", "c"];
  assertEquals(step(order, null, true), "a");
  assertEquals(step(order, null, false), "c");
  assertEquals(step(order, "a", true), "b");
  assertEquals(step(order, "b", false), "a");
  assertEquals(step(order, "c", true), null);
  assertEquals(step(order, "a", false), null);
  assertEquals(step(order, "gone", true), "a");
  assertEquals(step([], null, true), null);
});

Deno.test("n walks what needs you and wraps", () => {
  const needing = ["a", "b", "c"];
  assertEquals(nextNeeding(needing, null), "a");
  assertEquals(nextNeeding(needing, "x"), "a");
  assertEquals(nextNeeding(needing, "a"), "b");
  assertEquals(nextNeeding(needing, "c"), "a");
  assertEquals(nextNeeding(["a"], "a"), null);
  assertEquals(nextNeeding([], null), null);
});

Deno.test("n's queue: needs you first, then unread, sidebar order kept", () => {
  const queue = nextQueue(["b", "a"], ["d", "a", "c"]);
  assertEquals(queue, ["b", "a", "d", "c"]);
  // The open one is skipped, and the walk wraps.
  assertEquals(nextNeeding(queue, "a"), "d");
  assertEquals(nextNeeding(queue, "c"), "b");
  // Not in the queue: the first entry.
  assertEquals(nextNeeding(queue, "z"), "b");
  assertEquals(nextQueue([], []), []);
});

Deno.test("n says why it stays put", () => {
  assertEquals(caughtUpNote([], null), "All caught up.");
  assertEquals(caughtUpNote([], "a"), "All caught up.");
  assertEquals(
    caughtUpNote(["a"], "a"),
    "Nothing else needs you or is unread.",
  );
  assertEquals(caughtUpNote(["a", "b"], "a"), "");
});

Deno.test("a tooltip carries the key from the table", async () => {
  const { tipText, isMacPlatform } = await import(
    "../src/client/shortcuts.ts"
  );
  assertEquals(tipText("Archive", "archive", true), "Archive (e)");
  assertEquals(
    tipText("Go to Claims", "go-claims", false),
    "Go to Claims (g c)",
  );
  assertEquals(tipText("Send", "send", true), "Send (⌘↵)");
  assertEquals(tipText("Send", "send", false), "Send (Ctrl↵)");
  assertEquals(isMacPlatform("MacIntel"), true);
  assertEquals(isMacPlatform("iPad"), true);
  assertEquals(isMacPlatform("Linux x86_64"), false);
  assertEquals(isMacPlatform("Win32"), false);
});

Deno.test("the first-run tip shows a few times, until closed or ? is used", async () => {
  const { nudge, NUDGE_TIMES } = await import("../src/client/shortcuts.ts");
  assertEquals(nudge(null), { show: true, store: "1" });
  assertEquals(nudge("1"), { show: true, store: "2" });
  assertEquals(nudge(String(NUDGE_TIMES - 1)), {
    show: true,
    store: String(NUDGE_TIMES),
  });
  assertEquals(nudge(String(NUDGE_TIMES)), { show: false });
  assertEquals(nudge("done"), { show: false });
  // Anything else stored is left alone, not shown again.
  assertEquals(nudge("junk"), { show: false });
  assertEquals(nudge("-1"), { show: false });
});

Deno.test("after b parks the open session, the next for you, else stay", () => {
  // The queue as it was before the park, the parked one still in it.
  assertEquals(afterPark(["a", "b", "c"], "b"), "c");
  assertEquals(afterPark(["a", "b", "c"], "c"), "a");
  // Not queued (read and asking nothing): the first.
  assertEquals(afterPark(["a", "b"], "x"), "a");
  assertEquals(afterPark(["b"], "b"), null);
  assertEquals(afterPark([], "b"), null);
});

Deno.test("on Claims' Next, its keys win over the page's", () => {
  const claims = state({ scopes: new Set<Scope>(["page", "claims"]) });
  assertEquals(match(claims, press("j")), { run: "claims-next" });
  assertEquals(match(claims, press("k")), { run: "claims-previous" });
  assertEquals(match(claims, press("y")), { run: "claims-yes" });
  assertEquals(match(claims, press("x")), { run: "claims-no" });
  assertEquals(match(claims, press("r")), { run: "claims-note" });
  // The page's other keys still work there.
  assertEquals(match(claims, press("n")), { run: "next-needs" });
  assertEquals(match(claims, press("g")), { pending: "g" });
  // Elsewhere, Claims' keys do nothing and j is the sidebar's again.
  const page = state({ scopes: new Set<Scope>(["page"]) });
  assertEquals(match(page, press("y")), null);
  assertEquals(match(page, press("j")), { run: "next-session" });
  // In a session, y and x answer the bar that asks.
  assertEquals(match(state(), press("y")), { run: "answer-yes" });
  assertEquals(match(state(), press("x")), { run: "answer-no" });
  // Typing in a card's note box, none fires.
  assertEquals(match({ ...claims, typing: true }, press("y")), null);
});

Deno.test("a rename opened by `t` saves on Enter only, so typing past it cannot", () => {
  // `t` then the rest of a sentence, then a click into the composer.
  assertEquals(renameResult("key", "blur", "he pas", "Fix the build"), null);
  assertEquals(renameResult("key", "escape", "New name", "Old"), null);
  assertEquals(renameResult("key", "enter", " New name ", "Old"), "New name");
  // A click on the title is a deliberate edit: leaving the field saves it.
  assertEquals(renameResult("pointer", "blur", "New name", "Old"), "New name");
  assertEquals(renameResult("pointer", "enter", "New name", "Old"), "New name");
  assertEquals(renameResult("pointer", "escape", "New name", "Old"), null);
  // Nothing to save: empty, or unchanged.
  assertEquals(renameResult("pointer", "blur", "  ", "Old"), null);
  assertEquals(renameResult("key", "enter", "Old", "Old"), null);
});
