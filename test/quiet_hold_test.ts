import { assert, assertEquals } from "@std/assert";
import { heavyGroups, heavyProcess } from "../src/host/quiet-hold.ts";
import { parsePs } from "../src/host/load.ts";
import { heavyCommand } from "../src/host/quiet.ts";
import {
  heldFor,
  heldLine,
  NOT_QUIET,
  quietHeld,
} from "../src/client/quiet-view.ts";
import { Store } from "../src/host/store.ts";
import { rig, settle } from "./bus-rig.ts";

// helm (100) runs one Claude agent (200), found by its session id as a
// flag's value. The agent runs a build through a wrapper script, and an
// unrelated grep.
function psFor(token: string, build = true): string {
  return `
    1     0   0.0   1000 10-01:00:00 /sbin/launchd
  100     1  10.0 500000    02:00:00 deno run main.ts
  200   100   3.0 250000       20:00 /usr/local/bin/claude --session-id=${token}
  201   200   0.0   2800       01:00 /bin/zsh -c bash apple/scripts/build-scheme.sh App macOS
  202   201   0.0   2800       01:00 bash apple/scripts/build-scheme.sh App macOS
${
    build
      ? `  203   202  50.0  90000       00:59 /usr/bin/xcodebuild -scheme App
  204   203 140.0 300000       00:30 /usr/bin/swift-frontend -frontend -c a.swift
  205   203 150.0 310000       00:30 /usr/bin/swift-frontend -frontend -c b.swift`
      : ""
  }
  206   200   0.0   2800       00:05 /bin/zsh -c grep foo notes.txt
`;
}

Deno.test("quiet: wrapper scripts that build or test are heavy", () => {
  for (
    const [command, what] of [
      ["bash apple/scripts/build-scheme.sh App macOS", "bash"],
      ["./scripts/test.sh --fast", "./scripts/test.sh"],
      ["scripts/archive-app.sh", "scripts/archive-app.sh"],
      ["python3 tools/build.py", "python3 tools/build.py"],
      ["swift test --filter X 2>&1 | tail -30", "swift test"],
    ] as const
  ) {
    const found = heavyCommand(command);
    assert(found?.startsWith(what), `${command}: ${found}`);
  }
  assertEquals(heavyCommand("./scripts/lint.sh"), null);
  assertEquals(heavyCommand("/usr/bin/git status"), null);
  assertEquals(
    heavyCommand("./scripts/test.sh", {
      heavy: [],
      light: ["./scripts/test.sh"],
    }),
    null,
  );
});

Deno.test("quiet: a process is a build by its executable or runner", () => {
  assertEquals(heavyProcess("/usr/bin/xcodebuild -scheme App"), "xcodebuild");
  assertEquals(heavyProcess("/x/swift-frontend -frontend"), "swift-frontend");
  assertEquals(heavyProcess("deno test -A"), "deno test");
  assertEquals(heavyProcess("/usr/bin/python3 -m pytest tests"), "pytest");
  assertEquals(heavyProcess("node /x/node_modules/vite/bin/vite.js"), null);
  assertEquals(heavyProcess("/usr/local/bin/claude --session-id=a"), null);
  assertEquals(heavyProcess("bash scripts/build.sh"), null);
});

Deno.test("quiet: a build's group is its top heavy process and all under it", () => {
  const groups = heavyGroups(parsePs(psFor("tok")), 100, [
    { sessionId: "s", token: "tok" },
  ]);
  assertEquals(groups, [{
    sessionId: "s",
    what: "xcodebuild",
    pids: [203, 204, 205],
  }]);
});

Deno.test("quiet: the page says what is held", () => {
  const quiet = {
    ...NOT_QUIET,
    held: [{ sessionId: "s", what: "xcodebuild" }, {
      sessionId: "t",
      what: "pytest",
    }],
  };
  assertEquals(heldLine(quietHeld(quiet, [])), "2 builds are waiting.");
  assertEquals(heldFor(quiet, "s"), "xcodebuild");
  assertEquals(heldFor(quiet, "u"), null);
  assertEquals(heldLine(quietHeld(NOT_QUIET, [])), "");
});

type Signal = "SIGSTOP" | "SIGCONT";

async function holdRig(store?: Store) {
  const sent: [number, Signal][] = [];
  let ps = "";
  const r = await rig({
    ...(store ? { store } : {}),
    load: {
      pid: 100,
      ps: () => Promise.resolve(ps),
      signal: (pid, signal) => {
        sent.push([pid, signal]);
      },
    },
  });
  return {
    r,
    sent,
    setPs(text: string) {
      ps = text;
    },
  };
}

/** Lets a sample the host started run. */
async function sampled() {
  for (let i = 0; i < 3; i++) await settle();
}

Deno.test("quiet: a demo suspends a session's build and lets it go after", async () => {
  const { r, sent, setPs } = await holdRig();
  const id = await r.start();
  r.driver.processes = [{ sessionId: id, token: "tok" }];
  setPs(psFor("tok"));
  // No demo: nothing is signalled.
  await r.execute({ kind: "set-quiet", until: null });
  await sampled();
  assertEquals(sent, []);
  await r.execute({ kind: "set-quiet", until: r.clock.now + 3_600_000 });
  await sampled();
  assertEquals(sent, [[203, "SIGSTOP"], [204, "SIGSTOP"], [205, "SIGSTOP"]]);
  // Never the agent, its shell or the wrapper script.
  assert(!sent.some(([pid]) => pid === 200 || pid === 201 || pid === 202));
  assertEquals(r.host.describe().quiet.held, [{
    sessionId: id,
    what: "xcodebuild",
  }]);
  assert(
    r.host.eventsAfter(id, 0).some((e) =>
      e.kind === "helm.quiet" && e.text?.includes("Held `xcodebuild`")
    ),
  );
  // A second sample holds nothing twice.
  await r.execute({ kind: "set-quiet", until: r.clock.now + 7_200_000 });
  await sampled();
  assertEquals(sent.length, 3);
  sent.length = 0;
  await r.execute({ kind: "set-quiet", until: null });
  await sampled();
  assertEquals(sent, [[205, "SIGCONT"], [204, "SIGCONT"], [203, "SIGCONT"]]);
  assertEquals(r.host.describe().quiet.held, undefined);
  await r.host.stop();
});

Deno.test("quiet: a family the user writes to is let go, and not held again", async () => {
  const { r, sent, setPs } = await holdRig();
  const id = await r.start();
  r.finish(id, "done");
  await settle();
  r.driver.processes = [{ sessionId: id, token: "tok" }];
  setPs(psFor("tok"));
  await r.execute({ kind: "set-quiet", until: r.clock.now + 3_600_000 });
  await sampled();
  assertEquals(sent.length, 3);
  sent.length = 0;
  await r.execute({ kind: "prompt", sessionId: id, text: "go on" });
  await sampled();
  assertEquals(sent.map(([, s]) => s), ["SIGCONT", "SIGCONT", "SIGCONT"]);
  sent.length = 0;
  await r.execute({ kind: "set-quiet", until: r.clock.now + 7_200_000 });
  await sampled();
  assertEquals(sent, []);
  await r.host.stop();
});

Deno.test("quiet: a build that leaves its session is let go", async () => {
  const { r, sent, setPs } = await holdRig();
  const id = await r.start();
  r.driver.processes = [{ sessionId: id, token: "tok" }];
  setPs(psFor("tok"));
  await r.execute({ kind: "set-quiet", until: r.clock.now + 3_600_000 });
  await sampled();
  sent.length = 0;
  // The agent was stopped: its build is orphaned, outside any session.
  r.driver.processes = [];
  await r.execute({ kind: "set-quiet", until: r.clock.now + 7_200_000 });
  await sampled();
  assertEquals(sent.map(([, s]) => s), ["SIGCONT", "SIGCONT", "SIGCONT"]);
  await r.host.stop();
});

Deno.test("quiet: a start continues what a past run left held", async () => {
  const store = new Store(":memory:");
  store.database.exec(`CREATE TABLE IF NOT EXISTS quiet_held (
    pid INTEGER PRIMARY KEY, root INTEGER NOT NULL,
    session_id TEXT NOT NULL, what TEXT NOT NULL)`);
  store.database.exec(
    `INSERT INTO quiet_held VALUES (203, 203, 's', 'xcodebuild'),
       (204, 203, 's', 'xcodebuild')`,
  );
  const { r, sent } = await holdRig(store);
  assertEquals(sent, [[203, "SIGCONT"], [204, "SIGCONT"]]);
  assertEquals(r.host.describe().quiet.held, undefined);
  await r.host.stop();
});

Deno.test("quiet: approving with a note does not exempt the family", async () => {
  const { r } = await holdRig();
  const id = await r.start();
  await r.execute({ kind: "set-quiet", until: r.clock.now + 3_600_000 });
  const asked = r.driver.ask(id, "Bash", { command: "git push" });
  await settle();
  const [act] = r.host.pendingHeldActs();
  await r.execute({
    kind: "answer-held-act",
    sessionId: id,
    heldActId: act.id,
    digest: act.digest,
    decision: "allow",
    note: "fine, but keep it short",
  });
  assertEquals((await asked).outcome, "allow");
  await sampled();
  const call = r.driver.calls.findLast((call) =>
    call.method === "startSession" && call.id === id
  ) as { input: { commandCheck?: (tool: string, input: unknown) => unknown } };
  const check = call.input.commandCheck!;
  assert(check("Bash", { command: "swift test" }) !== null);
  // A message the user types does.
  await r.execute({ kind: "prompt", sessionId: id, text: "build it now" });
  assertEquals(check("Bash", { command: "swift test" }), null);
  await r.host.stop();
});
