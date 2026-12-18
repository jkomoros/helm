import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  busInstructions,
  DEFAULT_BUS_CONFIG,
  redMainFix,
} from "../src/host/bus.ts";
import { fixerBrief } from "../src/host/red-ci.ts";
import { rig, settle } from "./bus-rig.ts";

Deno.test("redMainFix: a merge by a red main's owner, or one that says it fixes a red main", () => {
  assert(redMainFix("Merge PR #12 (squash) in acme/app", ["acme/app"]));
  assert(redMainFix("Merge the main-fix PR", []));
  assert(redMainFix("Merge the fix for red main, PR #12", []));
  assert(redMainFix("Merge PR #13: revert #9, which broke main", []));
  assert(redMainFix("Land the PR to unbreak the build", []));
  assert(redMainFix("Merge PR #14: fix main", []));
  // Not a merge, or not about a red main: the card as before.
  assertEquals(
    redMainFix("Deploy the revert to production", ["acme/app"]),
    null,
  );
  assertEquals(redMainFix("Merge PR #12 (squash) in acme/app", []), null);
  assertEquals(redMainFix("Delete the main branch", []), null);
});

Deno.test("request_approval for merging a red main's fix raises no card", async () => {
  const r = await rig();
  const id = await r.start();
  r.finish(id, "Opened the fix.");
  await settle();
  const call = await r.driver.tool(id, "request_approval", {
    act: "Merge PR #13 in acme/app: revert #9, which broke main",
  });
  assertEquals(call.isError, false, call.text);
  assertStringIncludes(call.text, "No card");
  assertStringIncludes(call.text, "watch main");
  const after = r.host.listSessions().find((s) => s.id === id)!;
  assertEquals(after.awaits, undefined);
  // Anything else still raises its card.
  const other = await r.driver.tool(id, "request_approval", {
    act: "Merge PR #12 (squash) in acme/app",
  });
  assertStringIncludes(other.text, "Approve card");
  await r.host.stop();
});

Deno.test("the agents' guidance and the fixer's brief say a red main's fix is pre-authorized", () => {
  const text = busInstructions(DEFAULT_BUS_CONFIG);
  assertStringIncludes(text, "a red main you own");
  assertStringIncludes(text, "no request_approval, no Approve card");
  const brief = fixerBrief("acme/app", {
    workflows: [{ name: "lint", url: "u" }],
    sha: "abc1234def",
    since: "2026-12-16T14:02:00Z",
  });
  assertStringIncludes(brief, "Do not call request_approval");
  assertStringIncludes(brief, "watch main until it is green");
});
