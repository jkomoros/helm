import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { ClaimsStore } from "../src/host/claims/store.ts";
import { Store } from "../src/host/store.ts";
import { Drafts } from "../src/client/drafts.ts";
import {
  CommentDrafts,
  forHelm,
  withoutReference,
  withReference,
} from "../src/client/overview-model.ts";
import { quotesFrame } from "../src/host/quotes.ts";
import { claudeEvents } from "./fake-driver.ts";
import { rig, settle } from "./bus-rig.ts";

class MemoryStorage {
  #items = new Map<string, string>();
  getItem(key: string) {
    return this.#items.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.#items.set(key, value);
  }
}

const lastInput = (r: Awaited<ReturnType<typeof rig>>) =>
  (r.driver.calls.findLast((call) => call.method === "prompt") as {
    input: { text: string };
  }).input.text;

const lastPrompt = (r: Awaited<ReturnType<typeof rig>>, id: string) =>
  r.host.eventsAfter(id, 0).filter((event) => event.kind === "helm.prompt")
    .at(-1)!;

Deno.test("chips survive a reload in order, and a sent message clears only its own", () => {
  const storage = new MemoryStorage();
  const chips = new CommentDrafts(new Drafts(storage));
  assert(chips.add("s", { seq: 4, who: "agent", quote: "first", text: "" }));
  assert(chips.add("s", { seq: 2, who: "you", quote: "second", text: "" }));
  assert(chips.add("s", { mark: 9, quote: "third", text: "Why?" }));
  // A reload: a new store over the same storage.
  const reloaded = new CommentDrafts(new Drafts(storage));
  const list = reloaded.list("s");
  assertEquals(list.map((chip) => chip.quote), ["first", "second", "third"]);
  assertEquals(forHelm(list), [
    { seq: 4, quote: "first", text: "" },
    { seq: 2, quote: "second", text: "" },
    { mark: 9, quote: "third", text: "Why?" },
  ]);
  // The same words quoted from two messages are two chips.
  reloaded.add("s", { seq: 7, who: "agent", quote: "first", text: "" });
  reloaded.sent("s", list);
  assertEquals(new CommentDrafts(new Drafts(storage)).list("s"), [
    { seq: 7, who: "agent", quote: "first", text: "" },
  ]);
});

Deno.test("quotes from the chat are framed by who said them, in order, and kept out of typed and claims", async () => {
  const store = new Store(":memory:");
  const r = await rig({ store });
  const id = await r.start("Ship it on Friday, never on a weekend.");
  r.finish(id, "I will open the PR now.");
  r.driver.emit(
    id,
    claudeEvents.assistant("The sub-agent found three callers.", "toolu_9"),
  );
  await settle();
  const events = r.host.eventsAfter(id, 0);
  const mine = events.find((event) => event.kind === "helm.prompt")!;
  const agents = events.find((event) =>
    event.text === "I will open the PR now." && event.parentToolUseId === null
  )!;
  const subs = events.find((event) => event.parentToolUseId === "toolu_9")!;
  const before = new ClaimsStore(store.database).queuedSteers(100).length;
  const sent = await r.execute({
    kind: "prompt",
    sessionId: id,
    text: "Which of these still holds?",
    comments: [
      // The user quotes their own earlier words.
      { seq: mine.seq, quote: "never on a weekend", text: "" },
      { seq: agents.seq, quote: "open the PR", text: "Not yet." },
      { seq: subs.seq, quote: "three callers", text: "" },
    ],
  });
  assertEquals(sent.status, "succeeded", JSON.stringify(sent));
  await settle();
  const input = lastInput(r);
  const order = [
    "Passage [1], the user's own earlier words, just now:\n> never on a weekend",
    "Passage [2], your words, just now:\n> open the PR\n" +
    "The user's comment on it:\nNot yet.",
    "Passage [3], a sub-agent's words, just now:\n> three callers",
    "What they wrote besides:\n\nWhich of these still holds?",
  ].map((part) => {
    assertStringIncludes(input, part);
    return input.indexOf(part);
  });
  assertEquals(order, [...order].sort((a, b) => a - b));
  const native = lastPrompt(r, id).native as Record<string, unknown>;
  // Only what the user typed now is theirs: never a quote, even of
  // their own words.
  assertEquals(native.typed, "Not yet.\n\nWhich of these still holds?");
  assertEquals(
    (native.comments as { by: string }[]).map((each) => each.by),
    ["user", "agent", "subagent"],
  );
  // Each is placed where it was said, for the chat to light it up there.
  assertEquals(
    (native.comments as { seq?: number }[]).map((each) => each.seq),
    [mine.seq, agents.seq, subs.seq],
  );
  const queued = new ClaimsStore(store.database).queuedSteers(100);
  assertEquals(queued.length, before + 1);
  const steer = queued.at(-1)!.text;
  assert(!steer.includes("never on a weekend"), steer);
  assert(!steer.includes("three callers"), steer);
  // owner_messages offers the typed words only.
  const owner = await r.driver.tool(id, "owner_messages", {});
  assertStringIncludes(owner.text, "Which of these still holds?");
  assert(!owner.text.includes("three callers"), owner.text);
  await r.host.stop();
});

Deno.test("chips alone send, and give the user no words to relay or capture", async () => {
  const store = new Store(":memory:");
  const r = await rig({ store });
  const id = await r.start("Keep the API small.");
  r.finish(id, "Done.");
  await settle();
  const mine = r.host.eventsAfter(id, 0).find((event) =>
    event.kind === "helm.prompt"
  )!;
  const before = new ClaimsStore(store.database).queuedSteers(100).length;
  const sent = await r.execute({
    kind: "prompt",
    sessionId: id,
    text: "  ",
    comments: [{ seq: mine.seq, quote: "Keep the API small.", text: "" }],
  });
  assertEquals(sent.status, "succeeded", JSON.stringify(sent));
  await settle();
  assertStringIncludes(lastInput(r), "> Keep the API small.");
  assertStringIncludes(lastInput(r), "look at these");
  const prompt = lastPrompt(r, id);
  assertEquals((prompt.native as Record<string, unknown>).typed, "");
  assertEquals(
    new ClaimsStore(store.database).queuedSteers(100).length,
    before,
  );
  // Nothing typed: nothing to pass on as the user's words.
  const owner = await r.driver.tool(id, "owner_messages", {});
  assert(!owner.text.includes(`${id}#${prompt.seq}`), owner.text);
  const relay = await r.driver.tool(id, "send_message", {
    to: "parent",
    text: "fyi",
    relay: `${id}#${prompt.seq}`,
  });
  assertEquals(relay.isError, true);
  await r.host.stop();
});

Deno.test("a quote sent while the agent works joins the running turn", async () => {
  const r = await rig();
  const id = await r.start("Go.");
  // The turn is still running: no result yet.
  r.driver.emit(id, claudeEvents.assistant("Working on the parser."));
  await settle();
  const said = r.host.eventsAfter(id, 0).findLast((event) =>
    event.text === "Working on the parser."
  )!;
  const prompts = r.driver.calls.filter((call) => call.method === "prompt")
    .length;
  const sent = await r.execute({
    kind: "prompt",
    sessionId: id,
    text: "",
    comments: [{ seq: said.seq, quote: "the parser", text: "Skip it." }],
  });
  assertEquals(sent.status, "succeeded", JSON.stringify(sent));
  await settle();
  assertEquals(
    r.driver.calls.filter((call) => call.method === "prompt").length,
    prompts + 1,
  );
  assertStringIncludes(lastInput(r), "Passage [1], your words");
  await r.host.stop();
});

Deno.test("the passages helm sends are numbered as the chips, and say how the user points at one", () => {
  const frame = quotesFrame([
    { quote: "first", text: "", by: "agent" },
    { quote: "second", text: "", by: "agent" },
  ]);
  assertStringIncludes(frame, "Passage [1], your words:\n> first");
  assertStringIncludes(frame, "Passage [2], your words:\n> second");
  assertStringIncludes(frame, 'starts "[2]" is about passage [2]');
});

Deno.test("a chip's reference line goes on the cursor's empty line, else at the end", () => {
  // An empty composer.
  assertEquals(withReference("", 0, 1), { value: "[1] ", cursor: 4 });
  // After words: a new line at the end, wherever the cursor is.
  assertEquals(withReference("[1] Yeah", 2, 2), {
    value: "[1] Yeah\n[2] ",
    cursor: 13,
  });
  // Trailing blank lines are not kept below the reference.
  assertEquals(withReference("Yeah\n\n", 0, 2).value, "Yeah\n[2] ");
  // The cursor on an empty line: the reference goes there.
  assertEquals(withReference("a\n\nb", 2, 3), {
    value: "a\n[3] \nb",
    cursor: 6,
  });
  // A cursor past the end is the end.
  assertEquals(withReference("x", 99, 1).value, "x\n[1] ");
});

Deno.test("removing a chip drops its bare reference and renumbers the later ones", () => {
  assertEquals(
    withoutReference("[1] one\n[2] \n[3] three", 2, 3),
    "[1] one\n[2] three",
  );
  // Words after the removed reference stay, pointing at nothing.
  assertEquals(
    withoutReference("[1] one\n[2] two", 1, 2),
    "one\n[1] two",
  );
  // Only "[N]" at a line's start, and only numbers of chips, change.
  assertEquals(
    withoutReference("see [2]\n[9] note\n[2] x", 1, 2),
    "see [2]\n[9] note\n[1] x",
  );
});
