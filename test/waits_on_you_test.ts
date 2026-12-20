import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import type { HostNotification, SessionRecord } from "../src/host/types.ts";
import { asksLabel, waitsOnYou } from "../src/client/attention.ts";
import { asksChime } from "../src/client/sounds.ts";
import { archiveHeld } from "../src/client/session-model.ts";
import { cwd, rig, settle } from "./bus-rig.ts";
import { asksToSend } from "../src/host/bus.ts";
import { acpEvents, claudeEvents } from "./fake-driver.ts";

const record = (r: Awaited<ReturnType<typeof rig>>, id: string) =>
  r.host.listSessions().find((s) => s.id === id)!;

Deno.test("waiting_on_user puts the session in Needs you until the user replies", async () => {
  const r = await rig();
  const id = await r.start();
  const call = await r.driver.tool(id, "waiting_on_user", {
    action: "Run `firebase login --reauth` on this machine",
  });
  assertEquals(call.isError, false, call.text);
  // Already while it works, before its first words: the user owes it.
  assertEquals(record(r, id).status, "working");
  assertEquals(record(r, id).asks, true);
  r.finish(id, "Still waiting on you for the login, so it can deploy.");
  await settle();
  const after = record(r, id);
  assertEquals(after.asks, true);
  assertEquals(after.awaits, {
    kind: "action",
    action: "Run `firebase login --reauth` on this machine",
  });
  assertEquals(waitsOnYou(after, 0), true);
  assertEquals(
    asksLabel(after),
    "Waiting on you: Run firebase login --reauth on this machine",
  );
  // Done is a reply: it clears.
  await r.execute({
    kind: "prompt",
    sessionId: id,
    text: "Done: Run `firebase login --reauth` on this machine",
  });
  r.finish(id, "Deployed.");
  await settle();
  assertEquals(record(r, id).asks, false);
  assertEquals(record(r, id).awaits, undefined);
  await r.host.stop();
});

Deno.test("Done on an action raised mid-turn clears it while the session still works", async () => {
  const r = await rig();
  const id = await r.start();
  const seen: SessionRecord[] = [];
  r.host.subscribe((note: HostNotification) => {
    if (note.type === "session" && note.session.id === id) {
      seen.push(note.session);
    }
  });
  await r.driver.tool(id, "waiting_on_user", {
    action: "Turn on remote automation in Safari. I carry on meanwhile.",
  });
  assertEquals(record(r, id).status, "working");
  assertEquals(seen.at(-1)?.awaits?.kind, "action");
  // Done while its turn still runs: the page hears at once that it is
  // answered, with no status change to carry it.
  await r.execute({
    kind: "prompt",
    sessionId: id,
    text: "Done: Turn on remote automation in Safari. I carry on meanwhile.",
    quick: true,
  });
  assertEquals(record(r, id).status, "working");
  assertEquals(record(r, id).asks, false);
  assertEquals(seen.at(-1)?.asks, false, JSON.stringify(seen.at(-1)));
  assertEquals(seen.at(-1)?.awaits, undefined);
  // A new action after it shows again.
  await r.driver.tool(id, "waiting_on_user", { action: "Sign in to npm" });
  assertEquals(seen.at(-1)?.awaits?.kind, "action");
  assertEquals(record(r, id).asks, true);
  await r.host.stop();
});

Deno.test("a sub-agent waiting on the user waits on the user, not its parent", async () => {
  const r = await rig();
  const parent = await r.start();
  const child = await r.spawn(parent);
  await r.driver.tool(child, "waiting_on_user", { action: "Sign in to npm" });
  r.finish(child, "Blocked on npm.");
  await settle();
  assertEquals(record(r, child).awaits?.kind, "action");
  assertEquals(record(r, child).asks, true);
  // Mark as done clears it too.
  await r.execute({ kind: "set-read", sessionId: child, state: "done" });
  assertEquals(record(r, child).asks, false);
  await r.host.stop();
});

Deno.test("a pitch marked by the agent waits on the user's decision", async () => {
  const r = await rig();
  const id = await r.start();
  const seen: SessionRecord[] = [];
  r.host.subscribe((note: HostNotification) => {
    if (note.type === "session" && note.session.id === id) {
      seen.push(note.session);
    }
  });
  await r.driver.tool(id, "mark_message", { label: "pitch" });
  r.finish(id, "The problem, and the design.");
  await settle();
  const after = record(r, id);
  assertEquals(after.asks, true);
  assertEquals(after.awaits?.kind, "pitch");
  assertEquals(asksLabel(after), "Pitch to approve");
  // The page heard of it, though the mark landed after the turn ended.
  assert(seen.at(-1)?.asks, JSON.stringify(seen.at(-1)));
  // A push back is a decision: it clears, as the reply that comes with it does.
  const mark = r.host.sessionOverview(id)!.marks[0];
  await r.execute({
    kind: "decide",
    sessionId: id,
    mark: mark.seq,
    verdict: "revise",
    note: "tighter",
  });
  assertEquals(record(r, id).asks, false);
  assertEquals(seen.at(-1)?.asks, false);
  await r.host.stop();
});

Deno.test("a sub-agent's plan waits on the user, as its parent may not relay it", async () => {
  const r = await rig();
  const parent = await r.start();
  const child = await r.spawn(parent);
  await r.driver.tool(child, "mark_message", { label: "plan" });
  r.finish(child, "1. a\n2. b");
  await settle();
  assertEquals(record(r, child).asks, true);
  await r.host.stop();
});

Deno.test("a parked session blocked anew comes back", async () => {
  const r = await rig();
  const id = await r.start();
  r.finish(id, "Working on it.");
  await settle();
  await r.execute({ kind: "set-parked", sessionId: id, parked: true });
  assertEquals(record(r, id).parked, true);
  await r.execute({ kind: "prompt", sessionId: id, text: "go" });
  // The user's reply unparks it; park it again while it works.
  await r.execute({ kind: "set-parked", sessionId: id, parked: true });
  await r.driver.tool(id, "mark_message", { label: "pitch" });
  r.finish(id, "Pitch.");
  await settle();
  assertEquals(record(r, id).asks, true);
  assertEquals(record(r, id).parked, false);
  await r.host.stop();
});

Deno.test("a chime when a session comes to wait on the user", () => {
  assertEquals(asksChime(false, true), "needs");
  assertEquals(asksChime(true, true), null);
  assertEquals(asksChime(undefined, true), null);
  assertEquals(asksChime(true, false), null);
});

Deno.test("waiting_on_user needs an action", async () => {
  const r = await rig();
  const id = await r.start();
  const call = await r.driver.tool(id, "waiting_on_user", { action: "" });
  assertEquals(call.isError, true);
  assertStringIncludes(call.text, "action");
  await r.host.stop();
});

const DRAFT = "Filed acme/app#12 on the flaky login test: " +
  "https://example.com/acme/app/issues/12. Does the retry look right to you?";

Deno.test("ask_user_to_send puts a draft to send in Needs you", async () => {
  const r = await rig();
  const id = await r.start();
  const call = await r.driver.tool(id, "ask_user_to_send", {
    to: "bob",
    via: "chat",
    message: DRAFT,
    link: "https://chat.example.com/channels/42",
  });
  assertEquals(call.isError, false, call.text);
  assertStringIncludes(call.text, "You do not send it");
  r.finish(id, "Filed it; a message to bob waits for you to send.");
  await settle();
  const after = record(r, id);
  assertEquals(after.asks, true);
  assertEquals(after.awaits, {
    kind: "action",
    action: "Send bob a message on chat",
    send: {
      to: "bob",
      via: "chat",
      message: DRAFT,
      link: "https://chat.example.com/channels/42",
    },
  });
  assertEquals(waitsOnYou(after, 0), true);
  assertEquals(asksLabel(after), "Send to bob · chat");
  // It waits on the user: in Needs you, not quiet.
  assertEquals(after.wait?.user, true);
  await r.host.stop();
});

Deno.test("Sent takes the draft out of Needs you", async () => {
  const r = await rig();
  const id = await r.start();
  await r.driver.tool(id, "ask_user_to_send", {
    to: "bob",
    via: "chat",
    message: DRAFT,
  });
  r.finish(id, "A message to bob waits for you.");
  await settle();
  assertEquals(record(r, id).awaits?.kind, "action");
  const prompts = r.driver.calls.filter((c) => c.method === "prompt").length;
  // Sent is Mark as done: no prompt to the agent.
  await r.execute({ kind: "set-read", sessionId: id, state: "done" });
  const after = record(r, id);
  assertEquals(after.asks, false);
  assertEquals(waitsOnYou(after, 0), false);
  assertEquals(
    r.driver.calls.filter((c) => c.method === "prompt").length,
    prompts,
  );
  await r.host.stop();
});

Deno.test("a reply passed to the agent arrives as the user's message", async () => {
  const r = await rig();
  const id = await r.start();
  await r.driver.tool(id, "ask_user_to_send", {
    to: "bob",
    via: "chat",
    message: DRAFT,
  });
  r.finish(id, "A message to bob waits for you.");
  await settle();
  // What the card's Pass to agent sends: the normal prompt, as the user.
  const text = "bob replied on chat:\n\nLooks right, ship it.";
  await r.execute({ kind: "prompt", sessionId: id, text });
  await settle();
  const typed = r.host.eventsAfter(id, 0).findLast((e) =>
    e.kind === "helm.prompt"
  )!;
  assertEquals((typed.native as { typed?: string }).typed, text);
  const given = r.driver.calls.findLast((c) =>
    c.method === "prompt" && c.id === id
  );
  assert(given?.method === "prompt");
  assertStringIncludes(given.input.text, "Looks right, ship it.");
  assertEquals((given.input.origin as { kind: string }).kind, "human");
  r.finish(id, "Shipping.");
  await settle();
  assertEquals(record(r, id).asks, false);
  await r.host.stop();
});

Deno.test("ask_user_to_send refuses a link that runs something, and an overlong draft", async () => {
  const r = await rig();
  const id = await r.start();
  const bad = await r.driver.tool(id, "ask_user_to_send", {
    to: "bob",
    via: "chat",
    message: DRAFT,
    link: "javascript:alert(1)",
  });
  assertEquals(bad.isError, true);
  assertStringIncludes(bad.text, "link");
  const long = await r.driver.tool(id, "ask_user_to_send", {
    to: "bob",
    via: "chat",
    message: "x".repeat(12_001),
  });
  assertEquals(long.isError, true);
  assertStringIncludes(long.text, "at most 12000");
  // An app's own scheme is fine.
  const app = await r.driver.tool(id, "ask_user_to_send", {
    to: "bob",
    via: "chat",
    message: DRAFT,
    link: "chatapp://channels/42",
  });
  assertEquals(app.isError, false, app.text);
  await r.host.stop();
});

Deno.test("a draft to send shows while the session keeps working", async () => {
  const r = await rig();
  const id = await r.start();
  r.driver.emit(id, claudeEvents.assistant("Filing the issue first."));
  await r.driver.tool(id, "ask_user_to_send", {
    to: "bob",
    via: "chat",
    message: DRAFT,
  });
  // It carries on: more words, a command, no end of turn.
  r.driver.emit(id, claudeEvents.assistant("Now watching CI meanwhile."));
  await settle();
  const now = record(r, id);
  assertEquals(now.status, "working");
  assertEquals(now.asks, true);
  assertEquals(now.awaits, {
    kind: "action",
    action: "Send bob a message on chat",
    send: { to: "bob", via: "chat", message: DRAFT },
  });
  assertEquals(waitsOnYou(now, 0), true);
  assertEquals(asksLabel(now), "Send to bob · chat");
  // Its turn ending answers nothing either.
  r.finish(id, "Watching.");
  await settle();
  assertEquals(record(r, id).awaits?.kind, "action");
  await r.host.stop();
});

Deno.test("an Antigravity session's draft to send shows while it works", async () => {
  const r = await rig({ providers: ["antigravity"] });
  const agy = r.other("antigravity");
  // As the real driver does over its tool socket.
  agy.source.capabilities.sessionTools = true;
  const receipt = await r.execute({
    kind: "start",
    trustDirectory: true,
    cwd,
    prompt: "file it and tell bob",
    provider: "antigravity",
  });
  assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
  const id = receipt.sessionId!;
  agy.emit(id, acpEvents.chunk("Filed it.", "step-1"));
  const call = await agy.tool(id, "ask_user_to_send", {
    to: "bob",
    via: "chat",
    message: DRAFT,
  });
  assertEquals(call.isError, false, call.text);
  agy.emit(id, acpEvents.chunk("Watching the deploy meanwhile.", "step-2"));
  await settle();
  const now = record(r, id);
  assertEquals(now.provider, "antigravity");
  assertEquals(now.status, "working");
  assertEquals(now.asks, true);
  assertEquals(now.awaits, {
    kind: "action",
    action: "Send bob a message on chat",
    send: { to: "bob", via: "chat", message: DRAFT },
  });
  assertEquals(waitsOnYou(now, 0), true);
  await r.host.stop();
});

Deno.test("ask_user_to_send takes a whole draft: a list, code, paragraphs", async () => {
  const r = await rig();
  const id = await r.start();
  const message = [
    "Hi bob, a few notes on the login fix:",
    "",
    ...Array.from(
      { length: 20 },
      (_, i) => `- point ${i + 1}: ${"x".repeat(60)}`,
    ),
    "",
    "```ts",
    "await retry(login, { times: 3 });",
    "```",
    "",
    "Does the retry look right to you?",
  ].join("\n");
  assert(message.length > 1_000);
  const call = await r.driver.tool(id, "ask_user_to_send", {
    to: "bob",
    via: "chat",
    message,
  });
  assertEquals(call.isError, false, call.text);
  r.finish(id, "A message to bob waits for you.");
  await settle();
  const after = record(r, id);
  assert(after.awaits?.kind === "action");
  assertEquals(after.awaits.send?.message, message);
  await r.host.stop();
});

Deno.test("a corrected draft replaces the one before it", async () => {
  const r = await rig();
  const id = await r.start();
  await r.driver.tool(id, "ask_user_to_send", {
    to: "bob",
    via: "chat",
    message: DRAFT,
  });
  const again = await r.driver.tool(id, "ask_user_to_send", {
    to: "bob",
    via: "chat",
    message: DRAFT + " Thanks!",
  });
  assertStringIncludes(again.text, "replaces any draft");
  r.finish(id, "Updated the message to bob.");
  await settle();
  const after = record(r, id);
  assertEquals(after.awaits, {
    kind: "action",
    action: "Send bob a message on chat",
    send: { to: "bob", via: "chat", message: DRAFT + " Thanks!" },
  });
  await r.host.stop();
});

Deno.test("request_archive is held while a draft waits to be sent", async () => {
  const r = await rig();
  const id = await r.start();
  await r.driver.tool(id, "ask_user_to_send", {
    to: "bob",
    via: "chat",
    message: DRAFT,
  });
  const ask = await r.driver.tool(id, "request_archive", {
    reason: "relayed everything",
  });
  assertEquals(ask.isError, true);
  assertStringIncludes(ask.text, "a message you drafted to bob on chat");
  assertStringIncludes(ask.text, "does not archive this session yet");
  r.finish(id, "A message to bob waits to be sent.");
  await settle();
  // Kept for the user, who is offered to archive it anyway; the draft
  // still waits on them.
  const held = record(r, id);
  assertEquals(held.archiveRequest?.to, "user");
  assertEquals(held.archiveRequest?.reason, "relayed everything");
  assertEquals(held.archiveRequest?.refused, undefined);
  assertEquals(held.awaits?.kind, "action");
  assertStringIncludes(archiveHeld(held) ?? "", "waits for you to send");
  // Sent: the draft is done, and the request stands plainly.
  await r.execute({ kind: "set-read", sessionId: id, state: "done" });
  const sent = record(r, id);
  assertEquals(sent.archiveRequest?.to, "user");
  assertEquals(archiveHeld(sent), undefined);
  // And asked again now, it is granted.
  const later = await r.driver.tool(id, "request_archive", { reason: "sent" });
  assertEquals(later.isError, false, later.text);
  await r.host.stop();
});

Deno.test("archive_child refuses a child whose draft waits to be sent", async () => {
  const r = await rig();
  const parent = await r.start();
  const child = await r.spawn(parent);
  await r.driver.tool(child, "ask_user_to_send", {
    to: "bob",
    via: "chat",
    message: DRAFT,
  });
  r.finish(child, "A message to bob waits for you.");
  r.finish(parent, "waiting on my child");
  await settle();
  const outcome = await r.driver.tool(parent, "archive_child", {
    sessionId: child,
  });
  assertEquals(outcome.isError, true);
  assertStringIncludes(outcome.text, "has not marked Sent");
  assertEquals(record(r, child).archived, false);
  await r.host.stop();
});

Deno.test("asksToSend spots an action that asks the user to send a message", () => {
  for (
    const yes of [
      "Send alice (al) the drafted message on chat",
      "Forward the email to bob",
      "Post the comment on acme/app#12",
      "DM alice about the flaky test",
      "Reply to bob's note on chat",
    ]
  ) assertEquals(asksToSend(yes), true, yes);
  for (
    const no of [
      "Run `firebase login --reauth` on this machine",
      "Sign in to npm",
      "Change the proxy setting",
      "Send a SIGHUP to the dev server",
    ]
  ) assertEquals(asksToSend(no), false, no);
});

Deno.test("waiting_on_user refuses a message to send: ask_user_to_send carries the draft", async () => {
  const r = await rig();
  const id = await r.start();
  const call = await r.driver.tool(id, "waiting_on_user", {
    action: "Send alice the drafted message on chat",
  });
  assertEquals(call.isError, true);
  assertStringIncludes(call.text, "Refused:");
  assertStringIncludes(call.text, "ask_user_to_send");
  r.finish(id, "Waiting.");
  await settle();
  assertEquals(record(r, id).awaits, undefined);
  await r.host.stop();
});

Deno.test("waiting_on_user for a drafted message leaves the draft card standing", async () => {
  const r = await rig();
  const id = await r.start();
  await r.driver.tool(id, "ask_user_to_send", {
    to: "alice",
    via: "chat",
    message: DRAFT,
  });
  const call = await r.driver.tool(id, "waiting_on_user", {
    action: "Send alice the drafted message on chat",
  });
  assertEquals(call.isError, false, call.text);
  assertStringIncludes(call.text, "Already listed");
  r.finish(id, "A message to alice waits for you.");
  await settle();
  const awaits = record(r, id).awaits;
  assert(awaits?.kind === "action");
  assertEquals(awaits.send?.message, DRAFT);
  await r.host.stop();
});

Deno.test("park_until refuses a user step to send a message with no draft", async () => {
  const r = await rig();
  const id = await r.start();
  const call = await r.driver.tool(id, "park_until", {
    conditions: [{
      kind: "user",
      action: "Send the drafted message to alice asking her to apply it",
    }],
    summary: "alice applies it",
  });
  assertEquals(call.isError, true);
  assertStringIncludes(call.text, "Refused:");
  assertStringIncludes(call.text, "ask_user_to_send");
  r.finish(id, "Waiting.");
  await settle();
  assertEquals(record(r, id).awaits, undefined);
  await r.host.stop();
});

Deno.test("a park on the user after a draft keeps the draft on its card", async () => {
  const r = await rig();
  const id = await r.start();
  await r.driver.tool(id, "ask_user_to_send", {
    to: "alice",
    via: "chat",
    message: DRAFT,
  });
  const call = await r.driver.tool(id, "park_until", {
    conditions: [{
      kind: "user",
      action: "Send the drafted message to alice, and pass on her reply",
    }],
    summary: "alice's reply",
  });
  assertEquals(call.isError, false, call.text);
  r.finish(id, "A message to alice waits for you.");
  await settle();
  const awaits = record(r, id).awaits;
  assert(awaits?.kind === "action");
  assertEquals(
    awaits.action,
    "Send the drafted message to alice, and pass on her reply",
  );
  assertEquals(awaits.send?.message, DRAFT);
  assertEquals(awaits.send?.to, "alice");
  await r.host.stop();
});

Deno.test("waiting_on_user for something else keeps an unsent draft on the card", async () => {
  const r = await rig();
  const id = await r.start();
  await r.driver.tool(id, "ask_user_to_send", {
    to: "alice",
    via: "chat",
    message: DRAFT,
  });
  const call = await r.driver.tool(id, "waiting_on_user", {
    action: "Sign in to npm",
  });
  assertEquals(call.isError, false, call.text);
  r.finish(id, "Waiting.");
  await settle();
  const awaits = record(r, id).awaits;
  assert(awaits?.kind === "action");
  assertEquals(awaits.action, "Sign in to npm");
  assertEquals(awaits.send?.message, DRAFT);
  await r.host.stop();
});
