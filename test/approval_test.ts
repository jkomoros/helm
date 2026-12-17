import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { asksLabel, waitsOnYou } from "../src/client/attention.ts";
import { awaitingGo, awaitingStep } from "../src/host/attention.ts";
import { busInstructions, DEFAULT_BUS_CONFIG } from "../src/host/bus.ts";
import { rig, settle } from "./bus-rig.ts";

const record = (r: Awaited<ReturnType<typeof rig>>, id: string) =>
  r.host.listSessions().find((s) => s.id === id)!;

const ACT = "Merge PR #12 (squash) in acme/app";

/** A parent, and a child of it that asked for the user's go and ended. */
async function approving(r: Awaited<ReturnType<typeof rig>>) {
  const parent = await r.start();
  r.finish(parent, "Started a child for it.");
  await settle();
  const child = await r.spawn(parent);
  await settle();
  const call = await r.driver.tool(child, "request_approval", {
    act: ACT,
    detail: "Tests pass; one file changed.",
    link: "https://example.com/acme/app/pull/12",
  });
  assertEquals(call.isError, false, call.text);
  assertStringIncludes(call.text, `Approved: ${ACT}`);
  r.driver.calls = [];
  r.finish(child, "Opened PR #12. It isn't merged; that needs your go.");
  await settle();
  return { parent, child };
}

Deno.test("a child's request_approval is the user's to approve, in Needs you", async () => {
  const r = await rig();
  const { parent, child } = await approving(r);
  const after = record(r, child);
  assertEquals(after.asks, true);
  assertEquals(after.awaits, {
    kind: "action",
    action: `Approve: ${ACT}`,
    approve: {
      act: ACT,
      detail: "Tests pass; one file changed.",
      link: "https://example.com/acme/app/pull/12",
    },
  });
  assertEquals(waitsOnYou(after, 0), true);
  assertEquals(asksLabel(after), `Approve: ${ACT}`);
  // The parent is told, and told not to ask again; nothing of it waits on
  // the user in the parent.
  const woke = r.driver.calls.find((c) => c.id === parent)!;
  assert(woke?.method === "prompt");
  assertStringIncludes(woke.input.text, "waiting on the user's go");
  assertStringIncludes(woke.input.text, "Do not relay it or ask the user");
  assertStringIncludes(woke.input.text, `    > ${ACT}`);
  r.finish(parent, "The child waits on its card.");
  await settle();
  assertEquals(record(r, parent).asks, false);
  await r.host.stop();
});

Deno.test("Approve gives the agent the user's words and clears the card", async () => {
  const r = await rig();
  const { child } = await approving(r);
  r.driver.calls = [];
  const receipt = await r.execute({
    kind: "prompt",
    sessionId: child,
    text: `Approved: ${ACT}`,
  });
  assertEquals(receipt.status, "succeeded");
  const given = r.driver.calls.find((c) => c.id === child)!;
  assert(given.method === "prompt");
  assertStringIncludes(given.input.text, `Approved: ${ACT}`);
  // While it works, and after, nothing waits on the user.
  r.finish(child, "Merged.");
  await settle();
  assertEquals(record(r, child).asks, false);
  assertEquals(record(r, child).awaits, undefined);
  await r.host.stop();
});

Deno.test("telling it something else clears the card too", async () => {
  const r = await rig();
  const { child } = await approving(r);
  await r.execute({
    kind: "prompt",
    sessionId: child,
    text: "Not yet: rebase it first.",
  });
  r.finish(child, "Rebased; tests pass.");
  await settle();
  assertEquals(record(r, child).asks, false);
  await r.host.stop();
});

Deno.test("a parent that asks the same again is settled by Approve below", async () => {
  const r = await rig();
  const { parent, child } = await approving(r);
  // It asks anyway, in prose.
  r.finish(parent, "Shall I have the child merge PR #12?");
  await settle();
  assertEquals(record(r, parent).asks, true);
  await r.execute({
    kind: "prompt",
    sessionId: child,
    text: `Approved: ${ACT}`,
  });
  await settle();
  assertEquals(record(r, parent).asks, false);
  await r.host.stop();
});

Deno.test("a turn ending on 'needs your go' in prose alone gets a card", async () => {
  const r = await rig();
  const parent = await r.start();
  const child = await r.spawn(parent);
  await settle();
  r.finish(
    child,
    "Opened the pull request.\n\nIt isn't merged; that needs your go.",
  );
  await settle();
  const after = record(r, child);
  assertEquals(after.asks, true);
  assertEquals(after.awaits, {
    kind: "action",
    action: "Give it your go",
    approve: { act: "It isn't merged; that needs your go.", guessed: true },
  });
  assertEquals(asksLabel(after), "Waiting for your go");
  await r.execute({ kind: "prompt", sessionId: child, text: "Approved." });
  r.finish(child, "Merged it.");
  await settle();
  assertEquals(record(r, child).asks, false);
  await r.host.stop();
});

Deno.test("awaitingGo reads only words that wait on the user's go", () => {
  for (
    const text of [
      "It isn't merged; that needs your go.",
      "Ready. Waiting for your approval to deploy.",
      "The PR is open and awaits your OK.",
      "Done the work.\n\nPushing requires your explicit sign-off.",
      "Merging is pending your go-ahead.",
    ]
  ) assert(awaitingGo(text) !== null, text);
  for (
    const text of [
      "Merged and deployed.",
      "It needs your review later, maybe.",
      "Needs your go.\n\nAnyway, all done now.",
      "```\nneeds your go\n```",
      "> that needs your go",
      "The flag is called go-ahead-mode.",
      "Your go-ahead was given earlier; merged.",
    ]
  ) assertEquals(awaitingGo(text), null, text);
});

const BRIEF_HANDOFF = [
  "Here's the brief. I didn't save it anywhere, so copy it to your " +
  "other-app agents from here.",
  "---",
  "**Brief: an export for other-app**",
  "GOAL\nAnyone with read access can feed the collection into a connector.",
  "- `tools/dump.ts` reads with the admin SDK.\n- The connector runs it.",
].join("\n\n");

Deno.test("a turn that leaves the user a brief to copy gets a card, dismissible", async () => {
  const r = await rig();
  const id = await r.start();
  r.finish(id, BRIEF_HANDOFF);
  await settle();
  const after = record(r, id);
  assertEquals(after.asks, true);
  assertEquals(after.awaits, {
    kind: "action",
    action: "Do the step it gave you",
    approve: {
      act:
        "I didn't save it anywhere, so copy it to your other-app agents from here.",
      guessed: true,
      step: true,
    },
  });
  assertStringIncludes(asksLabel(after)!, "Waiting on you: I didn't save it");
  // "Not waiting on me" marks it done.
  await r.execute({ kind: "set-read", sessionId: id, state: "done" });
  await settle();
  assertEquals(record(r, id).asks, false);
  await r.host.stop();
});

Deno.test("awaitingStep reads only words that hand the user a step", () => {
  for (
    const text of [
      BRIEF_HANDOFF,
      "Here's the prompt.\n\nPaste this into a new session in ~/Code/app.",
      "Drafted the reply. Send it to the team when you're ready.",
      "The fix is in. Run `deno task migrate` on your machine to apply it.",
      "Built it.\n\nYou'll need to sign in again before it can fetch.",
      "Once you've rotated the key, let me know and I'll redeploy.",
      "Copy the brief block below into the other repo's agent.",
    ]
  ) assert(awaitingStep(text) !== null, text);
  for (
    const text of [
      "Done. PR merged.",
      "Merged and deployed. CI is green on main.",
      "I'll send this to the parent when the tests pass.",
      "I copied it to the backup folder.",
      "Added a Copy button to the card.",
      "Fixed the bug where paste into the box lost newlines.",
      "```\ncopy it to your agents\n```",
      "> copy it to your agents",
      "You'll need to know this.\n\nAnyway, all done: merged.",
      "We run it locally in CI too; all green.",
    ]
  ) assertEquals(awaitingStep(text), null, text);
});

Deno.test("agents are told to propose a brief for another repository, not hand it over", () => {
  const text = busInstructions(DEFAULT_BUS_CONFIG).replace(/\s+/g, " ");
  assertStringIncludes(
    text,
    "Drafted a brief for work in another repository? Propose it with " +
      "spawn_session and that `cwd`; never hand it to the user to copy or " +
      "paste it into a session themselves.",
  );
});
