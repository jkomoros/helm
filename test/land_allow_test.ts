import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { mergeTarget } from "../src/host/land-allow.ts";
import { TOKEN_ISSUER_PREFIX } from "../src/host/types.ts";
import { rig, settle } from "./bus-rig.ts";

type Rig = Awaited<ReturnType<typeof rig>>;

const A = "Merge PR #12 (squash) in acme/app";
const B = "Merge PR #13 (squash) in acme/app";

const record = (r: Rig, id: string) =>
  r.host.listSessions().find((s) => s.id === id)!;

const acts = (r: Rig, id: string) =>
  record(r, id).approvals?.map((each) => each.approve.act) ?? [];

function lastGiven(r: Rig, id: string): string {
  const given = r.driver.calls.filter((c) =>
    c.id === id && c.method === "prompt"
  ).at(-1);
  assert(given?.method === "prompt", "no prompt was given");
  return given.input.text;
}

const allow = (r: Rig, id: string, number: number, allow = true) =>
  r.execute({
    kind: "allow-land",
    sessionId: id,
    repo: "acme/app",
    number,
    allow,
    sole: true,
  });

async function idle(r: Rig) {
  const id = await r.start("land the work");
  r.finish(id, "Opened PR #12.");
  await settle();
  return id;
}

Deno.test("mergeTarget reads a merge of one pull request and nothing more", () => {
  assertEquals(mergeTarget(A), { repo: "acme/app", number: 12 });
  assertEquals(mergeTarget("Merge PR #12"), { repo: null, number: 12 });
  assertEquals(mergeTarget("Squash-merge pull request acme/app#12."), {
    repo: "acme/app",
    number: 12,
  });
  assertEquals(
    mergeTarget("Merge PR #12", "https://github.com/acme/app/pull/12"),
    { repo: "acme/app", number: 12 },
  );
  for (
    const act of [
      "Merge PR #12 and deploy to production",
      "Merge PR #12, #13 in acme/app",
      "Deploy acme/app",
      "Merge PR #12 in acme/app then push the tag",
    ]
  ) assertEquals(mergeTarget(act), null, act);
  // A link to another pull request than the act names is not this merge.
  assertEquals(
    mergeTarget("Merge PR #12", "https://github.com/acme/app/pull/13"),
    null,
  );
});

Deno.test("allowing a pull request with no card tells the agent, and its later card is approved at once", async () => {
  const r = await rig();
  const id = await idle(r);
  r.driver.calls = [];
  const receipt = await allow(r, id, 12);
  assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
  assertEquals(lastGiven(r, id), "Approved: merge PR acme/app#12");
  assertEquals(record(r, id).landAllowed, ["acme/app#12"]);
  const call = await r.driver.tool(id, "request_approval", { act: A });
  assertEquals(call.isError, false, call.text);
  assertStringIncludes(call.text, "No card: approved already");
  // Only that merge: another still gets its card.
  const other = await r.driver.tool(id, "request_approval", { act: B });
  assertStringIncludes(other.text, "You have 1 Approve card standing");
  const more = await r.driver.tool(id, "request_approval", {
    act: "Merge PR #12 and deploy to production",
  });
  assertStringIncludes(more.text, "You have 2 Approve cards standing");
  r.finish(id, "Merged #12.");
  await settle();
  assertEquals(acts(r, id), [B, "Merge PR #12 and deploy to production"]);
  await r.host.stop();
});

Deno.test("allowing a pull request answers its standing card, and only that one", async () => {
  const r = await rig();
  const id = await idle(r);
  for (const act of [A, B]) {
    await r.driver.tool(id, "request_approval", { act });
  }
  r.finish(id, "Both wait on your go.");
  await settle();
  r.driver.calls = [];
  await allow(r, id, 12);
  const text = lastGiven(r, id);
  assertStringIncludes(text, `Approved: ${A}`);
  assertStringIncludes(text, `This answers your Approve card for “${A}”`);
  r.finish(id, "Merged #12.");
  await settle();
  assertEquals(acts(r, id), [B]);
  await r.host.stop();
});

Deno.test("taking the go back tells the agent, and a card is asked again", async () => {
  const r = await rig();
  const id = await idle(r);
  await allow(r, id, 12);
  r.finish(id, "Will merge.");
  await settle();
  r.driver.calls = [];
  await allow(r, id, 12, false);
  assertStringIncludes(lastGiven(r, id), "don't merge PR acme/app#12");
  assertEquals(record(r, id).landAllowed, undefined);
  const call = await r.driver.tool(id, "request_approval", { act: A });
  assertStringIncludes(call.text, "You have 1 Approve card standing");
  await r.host.stop();
});

Deno.test("only the user allows a pull request to land", async () => {
  const r = await rig();
  const id = await idle(r);
  for (const issuedBy of [`session:${id}`, `${TOKEN_ISSUER_PREFIX}t1`]) {
    const receipt = await r.execute({
      kind: "allow-land",
      sessionId: id,
      repo: "acme/app",
      number: 12,
      allow: true,
      issuedBy,
    });
    assertEquals(receipt.status, "failed", issuedBy);
  }
  assertEquals(record(r, id).landAllowed, undefined);
  const call = await r.driver.tool(id, "request_approval", { act: A });
  assertStringIncludes(call.text, "You have 1 Approve card standing");
  await r.host.stop();
});
