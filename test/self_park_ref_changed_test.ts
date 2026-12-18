import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { waitLine } from "../src/client/attention.ts";
import type { CheckOutcome, CheckRunner } from "../src/host/lifecycle.ts";
import {
  DEFAULT_SELF_PARK_CONFIG,
  digestOf,
  REF_WATCH_MS,
  type RefReader,
} from "../src/host/waits.ts";
import type { InputOrigin, WaitEvent } from "../src/host/types.ts";
import { rig, settle } from "./bus-rig.ts";

type Rig = Awaited<ReturnType<typeof rig>>;

const given = (r: Rig, id: string) =>
  r.driver.calls.flatMap((call) =>
    call.method === "prompt" && call.id === id
      ? [{ text: call.input.text, origin: call.input.origin as InputOrigin }]
      : []
  );

const record = (r: Rig, id: string) =>
  r.host.listSessions().find((s) => s.id === id)!;

const tickets: RefReader = {
  name: "tickets",
  pattern: "\\btk-\\d+\\b",
  command: ["tickets", "show", "{ref}", "--last", "3"],
};

/** A fake reader: prints `out` for a ticket, or fails as `outcome` says. */
function fakeReader() {
  const state = {
    out: "tk-1: build is red\nalice: looking\n",
    fail: null as CheckOutcome | null,
    ran: [] as string[][],
  };
  const check: CheckRunner = (command) => {
    state.ran.push(command);
    return Promise.resolve(
      state.fail ??
        { code: 0, stdout: state.out, stderr: "", timedOut: false },
    );
  };
  return { state, check };
}

async function parked(readers: RefReader[] = [tickets]) {
  const reader = fakeReader();
  const r = await rig({
    waitCheck: reader.check,
    selfPark: { ...DEFAULT_SELF_PARK_CONFIG, refReaders: readers },
  });
  const id = await r.start();
  return { r, id, reader: reader.state };
}

async function look(r: Rig, ms = REF_WATCH_MS + 1000) {
  r.clock.now += ms;
  await r.host.waitWatch.tick();
  await settle();
}

Deno.test("ref-changed: refused with no readers, or a ref no reader reads", async () => {
  const none = await parked([]);
  const park = none.r.driver.tools.get(none.id)!.find((tool) =>
    tool.name === "park_until"
  )!;
  assertStringIncludes(JSON.stringify(park.parameters), "ref-changed");
  const refused = await none.r.driver.tool(none.id, "park_until", {
    conditions: [{ kind: "ref-changed", ref: "tk-1" }],
    summary: "alice replies",
  });
  assertEquals(refused.isError, true);
  assertStringIncludes(refused.text, "selfPark.refReaders");
  await none.r.host.stop();

  const { r, id } = await parked();
  const listed = r.driver.tools.get(id)!.find((tool) =>
    tool.name === "park_until"
  )!;
  assertStringIncludes(
    JSON.stringify(listed.parameters),
    "the configured readers: tickets",
  );
  for (const ref of ["tk-x", "see tk-1", ""]) {
    const unknown = await r.driver.tool(id, "park_until", {
      conditions: [{ kind: "ref-changed", ref }],
      summary: "x",
    });
    assertEquals(unknown.isError, true, ref);
    assertStringIncludes(unknown.text, "tickets (/\\btk-\\d+\\b/)");
  }
  assertEquals(r.host.waitWatch.openOf(id), null);
  await r.host.stop();
});

Deno.test("ref-changed: an unreadable ref at park time is refused", async () => {
  const { r, id, reader } = await parked();
  reader.fail = {
    code: 1,
    stdout: "",
    stderr: "no such ticket\n",
    timedOut: false,
  };
  const refused = await r.driver.tool(id, "park_until", {
    conditions: [{ kind: "ref-changed", ref: "tk-9" }],
    summary: "x",
  });
  assertEquals(refused.isError, true);
  assertStringIncludes(refused.text, "no such ticket");
  assertEquals(r.host.waitWatch.openOf(id), null);
  await r.host.stop();
});

Deno.test("ref-changed: woken when what the reader prints changes, with its newest lines", async () => {
  const { r, id, reader } = await parked();
  const call = await r.driver.tool(id, "park_until", {
    conditions: [{ kind: "ref-changed", ref: "tk-1" }],
    summary: "alice replies on tk-1",
  });
  assertEquals(call.isError, false, call.text);
  assertStringIncludes(call.text, "tk-1 changes: helm runs the tickets reader");
  assertEquals(reader.ran.at(-1), ["tickets", "show", "tk-1", "--last", "3"]);
  const wait = r.host.waitWatch.openOf(id)!;
  assertEquals(wait.conditions[0], {
    kind: "ref-changed",
    ref: "tk-1",
    reader: "tickets",
    digest: await digestOf(reader.out),
    cwd: record(r, id).cwd,
  });
  r.finish(id, "Parked.");
  await settle();

  // Unchanged, but for trailing whitespace: no wake.
  reader.out = "tk-1: build is red  \nalice: looking\n\n";
  const reads = reader.ran.length;
  await look(r);
  assertEquals(reader.ran.length, reads + 1);
  assertEquals(given(r, id).length, 0);
  assert(record(r, id).wait);

  reader.out += "alice: fixed in #12, try again\n";
  await look(r);
  const woke = given(r, id);
  assertEquals(woke.length, 1);
  assertStringIncludes(woke[0].text, "Woken: tk-1 changes — tk-1 changed.");
  assertStringIncludes(woke[0].text, "alice: fixed in #12, try again");
  assertEquals(r.host.waitWatch.openOf(id), null);
  await r.host.stop();
});

Deno.test("ref-changed: a failing read is said on the row, and it keeps looking", async () => {
  const { r, id, reader } = await parked();
  await r.driver.tool(id, "park_until", {
    conditions: [{ kind: "ref-changed", ref: "tk-1" }],
    summary: "alice replies on tk-1",
  });
  r.finish(id, "Parked.");
  await settle();
  reader.fail = {
    code: 2,
    stdout: "",
    stderr: "connecting...\nerror: login expired\n",
    timedOut: false,
  };
  await look(r);
  const wait = record(r, id).wait!;
  assertEquals(
    wait.problem,
    "check failing: tickets: reading tk-1 failed: error: login expired",
  );
  assertStringIncludes(waitLine(wait), "check failing");
  assertEquals(given(r, id).length, 0);

  reader.fail = null;
  reader.out = "tk-1: build is red\nalice: looking\nalice: done\n";
  await look(r);
  assertStringIncludes(given(r, id)[0].text, "alice: done");
  await r.host.stop();
});

Deno.test("ref-changed: the baseline survives a restart", async () => {
  const { r, id, reader } = await parked();
  await r.driver.tool(id, "park_until", {
    conditions: [{ kind: "ref-changed", ref: "tk-1" }],
    summary: "alice replies on tk-1",
  });
  r.finish(id, "Parked.");
  await settle();
  // What a restart does: the cache is read back from the log.
  r.host.waitWatch.load();
  const wait = r.host.waitWatch.openOf(id) as WaitEvent;
  assertEquals(wait.conditions[0].kind, "ref-changed");
  await look(r);
  assertEquals(given(r, id).length, 0);
  reader.out = "something new\n";
  await look(r);
  assertEquals(given(r, id).length, 1);
  await r.host.stop();
});
