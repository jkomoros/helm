import { assertEquals } from "@std/assert";
import type { EventRecord, SessionRecord } from "../src/host/types.ts";
import { awaitingReplies, nameWord } from "../src/host/awaiting-replies.ts";
import {
  awaitingMatches,
  awaitingRows,
  firstLine,
} from "../src/client/awaiting.ts";
import { waitsOnYou } from "../src/client/attention.ts";
import { rig, settle } from "./bus-rig.ts";

const record = (r: Awaited<ReturnType<typeof rig>>, id: string) =>
  r.host.listSessions().find((s) => s.id === id)!;

const DRAFT = "**Can you look at the auth-broker PR?**\n\nhttps://x.test/pr/1";

async function sentDraft(to = "William") {
  const r = await rig();
  const id = await r.start();
  await r.driver.tool(id, "ask_user_to_send", {
    to,
    via: "chat",
    message: DRAFT,
  });
  r.finish(id, `A message to ${to} waits for you.`);
  await settle();
  // The card's Sent.
  await r.execute({ kind: "set-read", sessionId: id, state: "done" });
  return { r, id };
}

Deno.test("a draft marked Sent waits on the reply, out of Needs you", async () => {
  const { r, id } = await sentDraft();
  const after = record(r, id);
  assertEquals(waitsOnYou(after, 0), false);
  assertEquals(after.awaitingReplies?.length, 1);
  const [item] = after.awaitingReplies!;
  assertEquals([item.to, item.via, item.message], ["William", "chat", DRAFT]);
  await r.host.stop();
});

Deno.test("an unsent draft is not waiting on others", async () => {
  const r = await rig();
  const id = await r.start();
  await r.driver.tool(id, "ask_user_to_send", {
    to: "bob",
    via: "chat",
    message: DRAFT,
  });
  r.finish(id, "A message to bob waits for you.");
  await settle();
  assertEquals(record(r, id).awaitingReplies, undefined);
  // A reply passed from the card itself, before Sent, answers it.
  await r.execute({ kind: "prompt", sessionId: id, text: "bob replied" });
  await settle();
  assertEquals(record(r, id).awaitingReplies, undefined);
  await r.host.stop();
});

Deno.test("passing the reply on takes it off the list", async () => {
  const { r, id } = await sentDraft();
  const seq = record(r, id).awaitingReplies![0].seq;
  // A message that names no one leaves it: the user may tell it anything.
  await r.execute({ kind: "prompt", sessionId: id, text: "also, fix CI" });
  assertEquals(record(r, id).awaitingReplies?.length, 1);
  await r.execute({
    kind: "awaiting-reply",
    sessionId: id,
    seq,
    why: "replied",
  });
  assertEquals(record(r, id).awaitingReplies, undefined);
  await r.host.stop();
});

Deno.test("a reply typed in the composer that names the person ends it", async () => {
  const { r, id } = await sentDraft("William Wilk");
  await r.execute({ kind: "prompt", sessionId: id, text: "william says yes" });
  assertEquals(record(r, id).awaitingReplies, undefined);
  await r.host.stop();
});

Deno.test("No reply needed takes it off the list, with no prompt", async () => {
  const { r, id } = await sentDraft();
  const prompts = r.driver.calls.filter((c) => c.method === "prompt").length;
  const seq = record(r, id).awaitingReplies![0].seq;
  const receipt = await r.execute({
    kind: "awaiting-reply",
    sessionId: id,
    seq,
    why: "dismissed",
  });
  assertEquals(receipt.status, "succeeded");
  assertEquals(record(r, id).awaitingReplies, undefined);
  assertEquals(
    r.driver.calls.filter((c) => c.method === "prompt").length,
    prompts,
  );
  await r.host.stop();
});

Deno.test("an archived session waits on no reply", async () => {
  const { r, id } = await sentDraft();
  await r.execute({ kind: "archive", sessionId: id, archived: true });
  assertEquals(record(r, id).awaitingReplies, undefined);
  await r.host.stop();
});

// The log alone, as drafts sent before the list existed are read.
let seq = 0;
const ev = (kind: string, native: Record<string, unknown>): EventRecord => ({
  sessionId: "s",
  seq: ++seq,
  ts: `2026-12-0${Math.min(9, seq)}T00:00:00Z`,
  source: "helm",
  kind,
  role: "system",
  text: null,
  toolName: null,
  toolUseId: null,
  parentToolUseId: null,
  native,
});
const draft = (to: string) =>
  ev("helm.waiting-on-user", {
    action: `Send ${to} a message on chat`,
    send: { to, via: "chat", message: `hi ${to}` },
  });
const wait = (id: string, summary = "x") =>
  ev("helm.wait", { id, summary, conditions: [] });
const end = (id: string, why: string, issuedBy?: string) =>
  ev("helm.wait-end", { id, why, ...(issuedBy ? { issuedBy } : {}) });

Deno.test("the list reads only what the user cleared as sent", () => {
  seq = 0;
  const events = [
    draft("alice"),
    wait("w1"),
    end("w1", "cleared", "alice-laptop"), // Sent
    draft("bob"),
    wait("w2"),
    end("w2", "user", "me"), // answered on the card
    draft("carol"),
    wait("w3"),
    end("w3", "cleared", "session:s"), // the agent stopped waiting
    draft("dave"),
    wait("w4"),
    end("w4", "replaced"),
  ];
  assertEquals(awaitingReplies(events).map((each) => each.to), ["alice"]);
  assertEquals(awaitingReplies(events)[0].sentAt, events[2].ts);
});

Deno.test("a newer message to the same person replaces the older", () => {
  seq = 0;
  const events = [
    draft("alice"),
    wait("w1"),
    end("w1", "cleared", "me"),
    draft("Alice"),
    wait("w2"),
    end("w2", "cleared", "me"),
  ];
  const list = awaitingReplies(events);
  assertEquals(list.map((each) => each.seq), [4]);
});

Deno.test("a wait that names the person, fired, ends it; others do not", () => {
  seq = 0;
  const sent = [
    draft("William Wilk"),
    wait("w1"),
    end("w1", "cleared", "me"),
  ];
  assertEquals(
    awaitingReplies([
      ...sent,
      wait("w2", "auth-broker apply by Ian or William"),
      end("w2", "fired"),
    ]).length,
    0,
  );
  assertEquals(
    awaitingReplies([...sent, wait("w3", "CI green"), end("w3", "fired")])
      .length,
    1,
  );
  // Only the first word of the name: "Wilk" alone, or a word like "the",
  // does not count.
  assertEquals(
    awaitingReplies([...sent, wait("w5", "Wilk's PR"), end("w5", "fired")])
      .length,
    1,
  );
  assertEquals(
    awaitingReplies([
      ...sent,
      wait("w4", "reply from William"),
      end("w4", "deadline"),
    ]).length,
    1,
  );
});

Deno.test("awaiting-reply-end names the one it ends", () => {
  seq = 0;
  const events = [
    draft("alice"),
    wait("w1"),
    end("w1", "cleared", "me"),
    draft("bob"),
    wait("w2"),
    end("w2", "cleared", "me"),
    ev("helm.awaiting-reply-end", { seq: 1, why: "replied" }),
  ];
  assertEquals(awaitingReplies(events).map((each) => each.to), ["bob"]);
});

const session = (id: string, extra: Partial<SessionRecord>) =>
  ({ id, title: id, archived: false, ...extra }) as SessionRecord;

Deno.test("rows: newest sent first, archived left out; matched by name", () => {
  const item = (to: string, sentAt: string) => ({
    seq: 1,
    to,
    via: "chat",
    message: "x",
    sentAt,
  });
  const rows = awaitingRows([
    session("a", { awaitingReplies: [item("William", "2026-12-01")] }),
    session("b", { awaitingReplies: [item("Ian", "2026-12-03")] }),
    session("c", {
      archived: true,
      awaitingReplies: [item("Zed", "2026-12-04")],
    }),
  ]);
  assertEquals(rows.map((row) => row.to), ["Ian", "William"]);
  assertEquals(
    awaitingMatches("will says go ahead", rows).map((row) => row.to),
    ["William"],
  );
  assertEquals(awaitingMatches("ok", rows), []);
  assertEquals(awaitingMatches("nothing here", rows), []);
});

Deno.test("firstLine: the first words, without marks", () => {
  assertEquals(firstLine("\n\n**Title:** Fix it\nmore"), "Title: Fix it");
  assertEquals(firstLine("- a list item"), "a list item");
});

Deno.test("nameWord: the first word that names someone", () => {
  assertEquals(nameWord("the platform team"), "platform");
  assertEquals(nameWord("William (Slack)"), "william");
  assertEquals(nameWord("Al"), null);
});
