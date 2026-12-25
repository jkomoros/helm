// Dreams: the backlog spare quota is spent on (docs/spare-quota.md). The
// user adds, edits and ranks; an agent only proposes, and a proposal waits.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  type Dream,
  DreamBook,
  isAccepted,
  newestOf,
  SEED_DREAMS,
  similarTitles,
} from "../src/host/dreams.ts";
import {
  BRIEF_MAX_DREAMS,
  landRefusal,
  runnable,
  saysLand,
  spareBrief,
} from "../src/host/spare-run.ts";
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
});

Deno.test("the backlog has no cap: 150 proposals all wait", () => {
  const dreams = book();
  for (let i = 0; i < 150; i++) {
    dreams.propose({ title: `p${i}` }, "s", "/r");
  }
  const waiting = dreams.list().filter((dream) => dream.status === "proposed");
  assertEquals(waiting.length, 150);
  // The duplicate check still holds in a long backlog.
  let duplicate = false;
  try {
    dreams.propose({ title: "p7" }, "s", "/r");
  } catch {
    duplicate = true;
  }
  assert(duplicate);
});

Deno.test("a bounded reader takes the newest, in the given order", () => {
  const at = (i: number) => new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString();
  // Ranked oldest last, so the order kept is not the order by age.
  const all: Dream[] = Array.from({ length: 140 }, (_, i) => ({
    id: `d${i}`,
    title: `Dream ${i}`,
    body: "",
    kind: "build",
    size: "S",
    risk: "safe",
    repo: "/r",
    status: "open",
    rank: i + 1,
    source: "user",
    pr: null,
    note: null,
    createdAt: at(139 - i),
    updatedAt: at(139 - i),
  }));
  assertEquals(newestOf(all.slice(0, 10), 40), {
    kept: all.slice(0, 10),
    note: null,
  });
  const { kept, note } = newestOf(all, 40);
  assertEquals(kept.map((d) => d.id), all.slice(0, 40).map((d) => d.id));
  assertEquals(note, "the newest 40 of 140");
  const brief = spareBrief(
    {
      profile: "~/.claude",
      window: "five_hour",
      spendable: 0.5,
      resetsAt: Date.UTC(2026, 0, 1, 5),
      cutoff: Date.UTC(2026, 0, 1, 4),
    } as Parameters<typeof spareBrief>[0],
    "Claude",
    all,
    false,
  );
  assertStringIncludes(brief, `the newest ${BRIEF_MAX_DREAMS} of 140`);
  assertStringIncludes(brief, "[d0] Dream 0");
  assertStringIncludes(brief, `[d${BRIEF_MAX_DREAMS - 1}]`);
  assert(!brief.includes(`[d${BRIEF_MAX_DREAMS}]`));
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

Deno.test("what the user adds or accepts may land; an agent's proposal may not", () => {
  const dreams = book();
  const mine = dreams.save(undefined, { title: "Mine" }, "/r");
  assert(isAccepted(mine));
  const theirs = dreams.propose({ title: "Theirs" }, "s1", "/r");
  assert(!isAccepted(theirs));
  // A run may take a proposal; unfinished, it goes back to proposed.
  assertEquals(
    dreams.runUpdate(theirs.id, { status: "running" }).status,
    "running",
  );
  assertEquals(
    dreams.runUpdate(theirs.id, { status: "open" }).status,
    "proposed",
  );
  // Accept on one a run has under way keeps its status and accepts it.
  dreams.runUpdate(theirs.id, { status: "ready" });
  const later = dreams.save(theirs.id, {}, "/r", "ready");
  assertEquals([later.status, isAccepted(later)], ["ready", true]);
  // Rows from before the flag: the user's own are accepted, no others.
  const { accepted: _, ...old } = theirs;
  assert(!isAccepted(old as Dream));
  assert(isAccepted({ ...old, source: "user" } as Dream));
});

Deno.test("a run merges only the user's accepted, safe items", () => {
  const dreams = book();
  const safe = dreams.save(undefined, { title: "A", risk: "safe" }, "/r");
  const ask = dreams.save(undefined, { title: "B", risk: "ask" }, "/r");
  const theirs = dreams.propose({ title: "C", risk: "safe" }, "s", "/r");
  assertEquals(landRefusal([safe]), null);
  assertStringIncludes(landRefusal([])!, "No item");
  assertStringIncludes(landRefusal([ask])!, "ask first");
  assertStringIncludes(landRefusal([safe, theirs])!, "not accepted");
  assert(runnable(theirs) && runnable(safe));
  assert(!runnable({ ...theirs, status: "ready" }));
  assert(runnable({ ...safe, status: "ready" }));
});

Deno.test("an agent revises or withdraws only its own waiting proposal", async () => {
  const r = await rig({ helmDir: "/helm" });
  const mine = await r.start();
  const other = await r.start();
  await r.driver.tool(mine, "propose_dream", { title: "Cache the overview" });
  const dream = () =>
    r.host.describe().dreams.find((d) => d.source === `agent:${mine}`)!;
  const id = dream().id;

  const revised = await r.driver.tool(mine, "revise_dream", {
    id,
    body: "Only the sidebar's part",
    size: "S",
  });
  assertEquals(revised.isError, false, revised.text);
  assertEquals(dream().body, "Only the sidebar's part");
  assertEquals(dream().size, "S");
  assertEquals(dream().title, "Cache the overview");
  assertEquals(dream().status, "proposed");

  const theirs = await r.driver.tool(other, "revise_dream", { id, body: "x" });
  assertEquals(theirs.isError, true);

  const withdrawn = await r.driver.tool(mine, "revise_dream", {
    id,
    withdraw: true,
  });
  assertEquals(withdrawn.isError, false, withdrawn.text);
  assertEquals(dream().status, "dropped");

  // Once it is not waiting, it is the user's.
  const late = await r.driver.tool(mine, "revise_dream", { id, body: "y" });
  assertEquals(late.isError, true);
  await r.host.stop();
});

Deno.test("saysLand: only a whole message that says to land or merge", () => {
  for (
    const yes of [
      "land it",
      "Land it.",
      "OK, merge it!",
      "go ahead and land it",
      "yes merge PR #109",
      "please merge",
      "Approved: Merge PR #12 (squash) in acme/app",
    ]
  ) assert(saysLand(yes), yes);
  for (
    const no of [
      "don't land it",
      "land it once CI is green?",
      "can you merge it later",
      "why did the merge fail",
      "Not approved: don't merge PR #12",
    ]
  ) assert(!saysLand(no), no);
});
