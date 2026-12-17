import { assert, assertEquals } from "@std/assert";
import {
  attribute,
  commandLabel,
  LoadTracker,
  LoadWatch,
  parseEtime,
  parsePs,
} from "../src/host/load.ts";
import {
  chipText,
  chipTitle,
  heavyLoad,
  machineLine,
} from "../src/client/load.ts";
import type { LoadStatus } from "../src/host/types.ts";
import { FakeDriver } from "./fake-driver.ts";

// helm (100) runs a Claude agent (200, found by its --session-id), a Codex
// agent (300, by pid), and git of its own (400). The Claude agent runs
// pytest with two xdist workers through a shell; something outside helm
// (900) is busy too.
const PS = `
    1     0   0.0   1000 10-01:00:00 /sbin/launchd
  100     1  60.0 500000    02:00:00 deno run main.ts
  200   100   3.0 250000       20:00 /usr/local/bin/claude --output-format stream-json --session-id=aaaa-1111 --settings {}
  201   200   0.0   2800       11:30 /bin/zsh -c source snap.sh && python -m pytest tests -q -n 2
  202   201   8.0  90000       11:29 /usr/bin/python3 -m pytest tests -q -n 2
  203   202 140.0 300000       11:20 /usr/bin/python3 -c import sys;exec(eval(sys.stdin.readline()))
  204   202 150.0 310000       11:20 /usr/bin/python3 -c import sys;exec(eval(sys.stdin.readline()))
  205   200   0.0   2800       00:05 /bin/zsh -c grep aaaa-1111 notes.txt
  300   100   2.0 120000       05:00 /opt/bin/codex app-server
  301   300  90.0 200000       01:00 /opt/bin/cargo build --release
  400   100   1.0  10000       00:01 git status
  900     1 400.0 900000       30:00 /Applications/Other.app/Contents/MacOS/Other
`;

const AGENTS = [
  { sessionId: "claude-session", token: "aaaa-1111" },
  { sessionId: "codex-session", pid: 300 },
];

Deno.test("load: ps's elapsed times read as seconds", () => {
  assertEquals(parseEtime("00:05"), 5);
  assertEquals(parseEtime("11:30"), 690);
  assertEquals(parseEtime("02:00:00"), 7200);
  assertEquals(parseEtime("10-01:00:00"), 10 * 86400 + 3600);
});

Deno.test("load: a command's short name", () => {
  assertEquals(commandLabel("/usr/bin/python3 -m pytest tests -q"), "pytest");
  assertEquals(commandLabel("python3 -c import sys"), null);
  assertEquals(commandLabel("/bin/zsh -c make"), null);
  assertEquals(commandLabel("deno test --allow-read test/"), "deno test");
  assertEquals(commandLabel("npm run build"), "npm run build");
  assertEquals(commandLabel("/x/cargo build --release"), "cargo build");
  assertEquals(
    commandLabel("node /app/node_modules/vite/bin/vite.js --port 1"),
    "vite",
  );
  assertEquals(commandLabel("node /app/node_modules/tsc/lib/cli.js"), "tsc");
  assertEquals(commandLabel("python scripts/train.py"), "train");
  assertEquals(commandLabel("/usr/bin/rg foo"), "rg");
});

Deno.test("load: each process under helm is put down to its session", () => {
  const sample = attribute(parsePs(PS), 100, AGENTS);
  assertEquals(sample.helm, { cpu: 60, rss: 500000 });
  const claude = sample.sessions.get("claude-session")!;
  // The agent and everything it started; the grep that only names its id
  // is one of its own, not a second agent.
  assertEquals(claude.cpu, 301);
  assertEquals(claude.rss, 250000 + 2800 + 90000 + 300000 + 310000 + 2800);
  // The workers' bare `python -c` takes pytest's name from their parent.
  assertEquals(claude.label, "pytest");
  assertEquals(claude.seconds, 689);
  assert(claude.command!.includes("pytest"));
  const codex = sample.sessions.get("codex-session")!;
  assertEquals(codex.cpu, 92);
  assertEquals(codex.label, "cargo build");
  // helm's own git and the process outside helm are no session's.
  assertEquals(sample.sessions.size, 2);
});

Deno.test("load: an idle agent has no label", () => {
  const sample = attribute(
    parsePs(`  100 1 1.0 10 01:00 deno
  300 100 0.5 10 01:00 codex app-server
  301 300 0.0 10 00:10 /bin/zsh -c ls`),
    100,
    [{ sessionId: "s", pid: 300 }],
  );
  assertEquals(sample.sessions.get("s")?.label, undefined);
});

Deno.test("load: heavy only after the sustain, and the page told on change", () => {
  const tracker = new LoadTracker({ threshold: 50, sustain: 2 });
  const sample = attribute(parsePs(PS), 100, AGENTS);
  assert(tracker.take(sample));
  assertEquals(tracker.status().sessions.map((s) => s.heavy), [false, false]);
  // Most first.
  assertEquals(tracker.status().sessions[0].sessionId, "claude-session");
  assert(tracker.take(sample));
  assertEquals(tracker.status().sessions.map((s) => s.heavy), [true, true]);
  // The same again: nothing for the page.
  assertEquals(tracker.take(sample), false);
  // One sample under the threshold resets the run.
  const calm = attribute(parsePs(PS.replace(/ 90\.0 /, "  1.0 ")), 100, AGENTS);
  assert(tracker.take(calm));
  const codex = tracker.status().sessions.find((s) =>
    s.sessionId === "codex-session"
  )!;
  assertEquals(codex.heavy, false);
});

Deno.test("load: the watch asks the drivers and tells the page", async () => {
  const driver = new FakeDriver();
  driver.processes = AGENTS;
  const told: LoadStatus[] = [];
  const watch = new LoadWatch({
    helmPid: 100,
    ps: () => Promise.resolve(PS),
    agents: () => driver.agentProcesses(),
    busy: () => true,
    changed: (status) => told.push(status),
    config: { threshold: 50, sustain: 1 },
  });
  await watch.tick();
  assertEquals(told.length, 1);
  assertEquals(told[0].sessions.filter((s) => s.heavy).length, 2);
});

Deno.test("load: the page's chip and machine line", () => {
  const status: LoadStatus = {
    helm: { cpu: 12, rss: 400 * 1024 },
    sessions: [{
      sessionId: "a",
      cpu: 290.4,
      rss: 2 * 1024 * 1024,
      label: "pytest",
      command: "python -m pytest",
      seconds: 700,
      heavy: true,
    }, { sessionId: "b", cpu: 30, rss: 1024, heavy: false }],
  };
  assertEquals(chipText(heavyLoad(status, "a")!), "pytest · 290%");
  assertEquals(heavyLoad(status, "b"), null);
  const title = chipTitle(status.sessions[0]);
  assert(title.includes("python -m pytest"));
  assert(title.includes("2.0 GB"));
  assert(title.includes("11 min"));
  assertEquals(machineLine(status), "CPU: helm 12% · agents 320%");
  // Nothing heavy and helm calm: no line at all.
  assertEquals(
    machineLine({ ...status, sessions: [status.sessions[1]] }),
    null,
  );
  assertEquals(
    machineLine({ helm: { cpu: 70, rss: 1 }, sessions: [] }),
    "CPU: helm 70% · agents 0%",
  );
});
