// Dreams: the backlog spare quota is spent on (docs/spare-quota.md). The
// user adds, edits and ranks; an agent only proposes, and a proposal waits.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  type Dream,
  DreamBook,
  MAX_PROPOSED,
  SEED_DREAMS,
  similarTitles,
} from "../src/host/dreams.ts";
import { FOLLOW_UP_NUDGE } from "../src/host/bus.ts";
import { rig } from "./bus-rig.ts";

function book() {
  const rows = new Map<string, Dream>();
  let n = 0;
  return new DreamBook({
    dreams: () => [...rows.values()],
    putDream: (dream) => void rows.set(dream.id, dream),
  }, () => `d${++n}`);
}

Deno.test("the seed goes in once, open, in order", () => {
  const dreams = book();
  dreams.seed("/helm");
  dreams.seed("/helm");
  const all = dreams.list();
  assertEquals(all.length, SEED_DREAMS.length);
  assert(all.every((dream) => dream.status === "open"));
  assertEquals(all[0].title, SEED_DREAMS[0].title);
  assertEquals(all[0].repo, "/helm");
});

Deno.test("a proposal waits; the user accepts, edits and ranks", () => {
  const dreams = book();
  const mine = dreams.save(undefined, { title: "Mine" }, "/r");
  const theirs = dreams.propose(
    { title: " Theirs ", kind: "think", size: "S", risk: "safe" },
    "s1",
    "/repo",
  );
  assertEquals(theirs.status, "proposed");
  assertEquals(theirs.title, "Theirs");
  assertEquals(theirs.source, "agent:s1");
  // Defaults for what is left out: a build, middling, ask first.
  assertEquals([mine.kind, mine.size, mine.risk], ["build", "M", "ask"]);
  // Proposed sorts after open until accepted.
  assertEquals(dreams.list().map((d) => d.title), ["Mine", "Theirs"]);
  dreams.save(theirs.id, {}, "/r", "open");
  dreams.rank([theirs.id]);
  assertEquals(dreams.list().map((d) => d.title), ["Theirs", "Mine"]);
  const edited = dreams.save(mine.id, { body: "why", note: "half done" }, "/r");
  assertEquals([edited.title, edited.body, edited.note], [
    "Mine",
    "why",
    "half done",
  ]);
});

Deno.test("bad fields and too many proposals are refused", () => {
  const dreams = book();
  const refused = (run: () => unknown) => {
    try {
      run();
      return false;
    } catch {
      return true;
    }
  };
  assert(refused(() => dreams.propose({ title: "" }, "s", "/r")));
  assert(refused(() => dreams.propose({ title: "x", kind: "dig" }, "s", "/r")));
  assert(
    refused(() =>
      dreams.save(undefined, { title: "x" }, "/r", "gone" as "open")
    ),
  );
  for (let i = 0; i < MAX_PROPOSED; i++) {
    dreams.propose({ title: `p${i}` }, "s", "/r");
  }
  assert(refused(() => dreams.propose({ title: "one more" }, "s", "/r")));
});

Deno.test("only the user edits dreams; an agent proposes by its tool", async () => {
  const r = await rig({ helmDir: "/helm" });
  const id = await r.start();
  const agent = await r.host.execute({
    id: "agent-dream",
    issuedBy: `session:${id}`,
    kind: "save-dream",
    fields: { title: "Sneak in" },
  });
  assertEquals(agent.status, "failed");
  const proposed = await r.driver.tool(id, "propose_dream", {
    title: "Next step",
    body: "Because",
    kind: "build",
    size: "S",
    risk: "safe",
  });
  assertEquals(proposed.isError, false, proposed.text);
  assertStringIncludes(proposed.text, "waits");
  const dream = r.host.describe().dreams.find((d) => d.title === "Next step")!;
  assertEquals(dream.status, "proposed");
  const accepted = await r.execute({
    kind: "save-dream",
    dreamId: dream.id,
    fields: {},
    status: "open",
  });
  assertEquals(accepted.status, "succeeded", JSON.stringify(accepted));
  assertEquals(
    r.host.describe().dreams.find((d) => d.id === dream.id)!.status,
    "open",
  );
  await r.host.stop();
});

Deno.test("titles alike are those with nearly the same words", () => {
  assert(similarTitles("Add tests for the parser", "add Tests: parser"));
  assert(similarTitles("Split host.ts into folds", "Split host.ts in folds"));
  assert(!similarTitles("Add tests for the parser", "Speed up the parser"));
  assert(
    !similarTitles(
      "Add tests",
      "Add tests for the bus, the store and the page",
    ),
  );
  assert(similarTitles("?!", "?!"));
});

Deno.test("a proposal like one already there, in the same repo, is refused", () => {
  const dreams = book();
  const first = dreams.propose({ title: "Cache the overview" }, "s1", "/r");
  const twice = () =>
    dreams.propose({ title: "cache the Overview." }, "s2", "/r");
  let refusal = "";
  try {
    twice();
  } catch (error) {
    refusal = (error as Error).message;
  }
  assertStringIncludes(refusal, "Already in the user's Dreams");
  // Another repo's is its own; so is one like a dream that is done.
  dreams.propose({ title: "Cache the overview" }, "s1", "/other");
  // A dropped one stays refused: the user said no.
  dreams.save(first.id, {}, "/r", "dropped");
  let dropped = false;
  try {
    twice();
  } catch {
    dropped = true;
  }
  assert(dropped);
  dreams.save(first.id, {}, "/r", "done");
  assertEquals(twice().status, "proposed");
});

Deno.test("request_archive reminds a session that proposed nothing, once", async () => {
  const r = await rig({ helmDir: "/helm" });
  const quiet = await r.start();
  const first = await r.driver.tool(quiet, "request_archive", { reason: "x" });
  assertStringIncludes(first.text, FOLLOW_UP_NUDGE);
  const again = await r.driver.tool(quiet, "request_archive", { reason: "y" });
  assert(!again.text.includes(FOLLOW_UP_NUDGE), again.text);

  const proposer = await r.start();
  await r.driver.tool(proposer, "propose_dream", { title: "A next step" });
  const asked = await r.driver.tool(proposer, "request_archive", {
    reason: "done",
  });
  assertEquals(asked.isError, false, asked.text);
  assert(!asked.text.includes(FOLLOW_UP_NUDGE), asked.text);
  await r.host.stop();
});
