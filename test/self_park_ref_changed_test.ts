import {
  assert,
  assertEquals,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import { selfParkConfig } from "../src/config.ts";
import { waitLine } from "../src/client/attention.ts";
import {
  type CheckOutcome,
  type CheckRunner,
  runCheck,
} from "../src/host/lifecycle.ts";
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

/**
 * A fake reader that follows: `show` prints the ticket; `follow` blocks
 * until the test pushes a change (or fails it), as a server would.
 */
function followingReader() {
  const state = {
    shows: 0,
    kills: [] as string[],
    follows: [] as {
      command: string[];
      signal?: AbortSignal;
      done: (outcome: CheckOutcome) => void;
    }[],
  };
  const check: CheckRunner = (command, options) => {
    if (command[0] === "pkill") {
      state.kills.push(command.at(-1)!);
      return Promise.resolve({ code: 1, stdout: "", timedOut: false });
    }
    if (command[1] === "show") {
      state.shows++;
      return Promise.resolve({
        code: 0,
        stdout: "tk-1: build is red\n",
        stderr: "",
        timedOut: false,
      });
    }
    return new Promise((done) => {
      state.follows.push({ command, signal: options.signal, done });
      options.signal?.addEventListener(
        "abort",
        () => done({ code: null, stdout: "", stderr: "", timedOut: false }),
      );
    });
  };
  return { state, check };
}

const following: RefReader = {
  ...tickets,
  follow: ["tickets", "follow", "--seen", "{state}", "{ref}"],
};

async function followed() {
  const reader = followingReader();
  const followDir = await Deno.makeTempDir({ prefix: "helm-follow-test-" });
  const r = await rig({
    waitCheck: reader.check,
    selfPark: { ...DEFAULT_SELF_PARK_CONFIG, refReaders: [following] },
  });
  const id = await r.start();
  const call = await r.driver.tool(id, "park_until", {
    conditions: [{ kind: "ref-changed", ref: "tk-1" }],
    summary: "alice replies on tk-1",
  });
  assertEquals(call.isError, false, call.text);
  assertStringIncludes(call.text, "no polling");
  // Started by the park itself, after any leftover follow was stopped.
  await settle();
  assertEquals(reader.state.follows.length, 1);
  assertEquals(reader.state.kills.length, 1);
  assertStringIncludes(reader.state.kills[0], "-0\\.seen");
  r.finish(id, "Parked.");
  await settle();
  await r.host.waitWatch.tick();
  return { r, id, reader: reader.state, followDir };
}

Deno.test("selfPark.refReaders: follow must name {ref}", () => {
  const base = { name: "t", pattern: "x", command: ["t", "{ref}"] };
  assertEquals(
    selfParkConfig({ refReaders: [{ ...base, follow: ["t", "{ref}"] }] })
      .refReaders[0].follow,
    ["t", "{ref}"],
  );
  assertThrows(
    () => selfParkConfig({ refReaders: [{ ...base, follow: ["t"] }] }),
    Error,
    "names {ref}",
  );
});

Deno.test("ref-changed with a follow: woken when the server pushes a change, without polling", async () => {
  const { r, id, reader, followDir } = await followed();
  assertEquals(reader.follows.length, 1);
  const [run] = reader.follows;
  assertEquals(run.command.slice(0, 3), ["tickets", "follow", "--seen"]);
  assert(run.command[3].endsWith("-0.seen"));
  assertEquals(run.command[4], "tk-1");
  // However long it waits, nothing polls, and the one follow stands.
  const shows = reader.shows;
  for (let i = 0; i < 4; i++) await look(r, 11 * 60_000);
  assertEquals(reader.shows, shows);
  assertEquals(reader.follows.length, 1);
  assertEquals(record(r, id).wait!.next ?? null, null);

  run.done({
    code: 0,
    stdout: "tk-1 alice commented: fixed in #12\n",
    stderr: "",
    timedOut: false,
  });
  await settle();
  const woke = given(r, id);
  assertEquals(woke.length, 1);
  assertStringIncludes(woke[0].text, "alice commented: fixed in #12");
  assertEquals(r.host.waitWatch.followingCount(), 0);
  await r.host.stop();
  await Deno.remove(followDir, { recursive: true });
});

Deno.test("ref-changed with a follow: a failing follow is said and run again; the user's word stops it", async () => {
  const { r, id, reader } = await followed();
  reader.follows[0].done({
    code: 1,
    stdout: "",
    stderr: "error: not signed in\n",
    timedOut: false,
  });
  await settle();
  assertEquals(
    record(r, id).wait!.problem,
    "check failing: tickets: following tk-1 failed: error: not signed in",
  );
  // Not again at once: after a while.
  await look(r, 60_000);
  assertEquals(reader.follows.length, 1);
  await look(r);
  assertEquals(reader.follows.length, 2);
  // A run that waited its time out is run again, quietly.
  reader.follows[1].done({
    code: null,
    stdout: "",
    stderr: "",
    timedOut: true,
  });
  await settle();
  await look(r, 15_000);
  assertEquals(reader.follows.length, 3);
  assertEquals(given(r, id).length, 0);

  // The user speaks: the wait ends, and its follow is stopped.
  const live = reader.follows[2];
  r.host.waitWatch.userSpoke(id, "user");
  assert(live.signal?.aborted);
  await settle();
  // Its processes are stopped by their state file, once at its first run
  // (a crashed helm's leftover) and once now.
  assertEquals(reader.kills.length, 2);
  assertEquals(r.host.waitWatch.followingCount(), 0);
  await r.host.stop();
});

Deno.test("runCheck: an aborted command is stopped", async () => {
  const controller = new AbortController();
  const started = Date.now();
  const running = runCheck(["sleep", "30"], {
    cwd: "/",
    env: { PATH: Deno.env.get("PATH") ?? "/bin:/usr/bin" },
    timeoutMs: 60_000,
    signal: controller.signal,
  });
  setTimeout(() => controller.abort(), 50);
  const outcome = await running;
  assertEquals(outcome.code, null);
  assertEquals(outcome.timedOut, false);
  assert(Date.now() - started < 10_000);
});
