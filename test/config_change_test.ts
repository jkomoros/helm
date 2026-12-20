import {
  assert,
  assertEquals,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import { join } from "node:path";
import { asksLabel, waitsOnYou } from "../src/client/attention.ts";
import { Deployer } from "../src/deploy.ts";
import { busInstructions, DEFAULT_BUS_CONFIG } from "../src/host/bus.ts";
import {
  applyChange,
  applyEdits,
  CONFIG_BACKUPS_KEPT,
  ConfigChangeError,
  diffEdits,
  parsePath,
  previewChange,
  readEdits,
  warningsFor,
} from "../src/host/config-change.ts";
import { needsFor } from "../src/host/needs.ts";
import { orchestratorInstructions } from "../src/host/orchestrator.ts";
import { rig, settle } from "./bus-rig.ts";

type Rig = Awaited<ReturnType<typeof rig>>;

/** A config file in a directory of its own, and a data directory apart. */
function files(initial: unknown = { port: 4780, browser: { enabled: false } }) {
  const dir = Deno.makeTempDirSync({ prefix: "helm-config-change-" });
  const file = join(dir, "checkout", "helm.config.json");
  Deno.mkdirSync(join(dir, "checkout"));
  if (initial !== null) {
    Deno.writeTextFileSync(file, JSON.stringify(initial, null, 2) + "\n");
  }
  return {
    dir,
    file,
    backupDir: join(dir, "data", "config-backups"),
    baseDir: join(dir, "checkout"),
    remove: () => Deno.removeSync(dir, { recursive: true }),
  };
}

Deno.test("paths go into the JSON by dots, indexes and quoted keys", () => {
  assertEquals(parsePath("browser.enabled"), ["browser", "enabled"]);
  assertEquals(parsePath("allowedLogins[0]"), ["allowedLogins", 0]);
  assertEquals(parsePath('repos["~/Code/a.b"].kind'), [
    "repos",
    "~/Code/a.b",
    "kind",
  ]);
  assertEquals(parsePath('a["x\\"y"]'), ["a", 'x"y']);
  for (
    const bad of [
      "",
      "a..b",
      "a.",
      "a[",
      "a[x]",
      "__proto__.polluted",
      'a["constructor"].prototype',
    ]
  ) {
    assertThrows(() => parsePath(bad), ConfigChangeError);
  }
});

Deno.test("edits set, make missing objects, and remove", () => {
  const before = { browser: { enabled: false }, allowedLogins: ["a", "b"] };
  const after = applyEdits(before, [
    { path: "browser.enabled", value: true },
    { path: 'repos["~/Code/app"].kind', value: "notes" },
    { path: "allowedLogins[0]", remove: true },
    { path: "gone.away", remove: true },
  ]);
  assertEquals(after, {
    browser: { enabled: true },
    allowedLogins: ["b"],
    repos: { "~/Code/app": { kind: "notes" } },
  });
  // The original is not touched.
  assertEquals(before.browser.enabled, false);
  assertThrows(
    () => applyEdits({ port: 1 }, [{ path: "port.x", value: 1 }]),
    ConfigChangeError,
  );
  assertThrows(
    () => applyEdits({ a: [] }, [{ path: "a[3]", value: 1 }]),
    ConfigChangeError,
  );
});

Deno.test("the diff names only keys that changed", () => {
  const before = { a: 1, b: { c: true } };
  const edits = [
    { path: "a", value: 1 },
    { path: "b.c", remove: true as const },
    { path: "d", value: [1] },
  ];
  assertEquals(diffEdits(before, applyEdits(before, edits), edits), [
    { path: "b.c", before: "true" },
    { path: "d", after: "[1]" },
  ]);
});

Deno.test("loosening keys are warned of, others not", () => {
  assertEquals(warningsFor([{ path: "browser.enabled", value: true }]), [
    "browser gives sessions helm's own web browser.",
  ]);
  assertEquals(
    warningsFor([
      { path: "allowBypassPermissions", value: true },
      { path: "allowedLogins[0]", value: "x" },
      { path: "port", value: 1 },
    ]).length,
    3,
  );
  assertEquals(warningsFor([{ path: "nameSessions", value: false }]), []);
  assertStringIncludes(
    warningsFor([{ path: "cpuWatch.remotes[0].command", value: "x" }])[0],
    "runs as you",
  );
});

Deno.test("edits an agent gives are checked for shape", () => {
  assertThrows(() => readEdits([]), ConfigChangeError);
  assertThrows(() => readEdits([{ value: 1 }]), ConfigChangeError);
  assertThrows(() => readEdits([{ path: "a" }]), ConfigChangeError);
  assertEquals(readEdits([{ path: "a", remove: true, value: 3 }]), [
    { path: "a", remove: true },
  ]);
  assertEquals(readEdits([{ path: "a", value: null }]), [
    { path: "a", value: null },
  ]);
});

Deno.test("a change helm would not start on, or one that changes nothing, is refused", () => {
  const f = files();
  try {
    assertThrows(
      () => previewChange(f, [{ path: "port", value: "high" }]),
      ConfigChangeError,
      "port must be a whole number",
    );
    assertThrows(
      () => previewChange(f, [{ path: "port", value: 4780 }]),
      ConfigChangeError,
      "change nothing",
    );
    const ask = previewChange(f, [{ path: "browser.enabled", value: true }]);
    assertEquals(ask.diff, [{
      path: "browser.enabled",
      before: "false",
      after: "true",
    }]);
  } finally {
    f.remove();
  }
});

Deno.test("Apply backs up into the data directory, writes whole, keeps 20", () => {
  const f = files();
  try {
    const edits = [{ path: "browser.enabled", value: true }];
    const { backup } = applyChange(f, edits, new Date("2026-12-20T10:00:00Z"));
    assert(backup?.startsWith(f.backupDir));
    assertEquals(
      JSON.parse(Deno.readTextFileSync(backup!)).browser.enabled,
      false,
    );
    const text = Deno.readTextFileSync(f.file);
    assertEquals(
      text,
      JSON.stringify({ port: 4780, browser: { enabled: true } }, null, 2) +
        "\n",
    );
    // Nothing else beside the config: no backup, no temp file.
    assertEquals(
      [...Deno.readDirSync(join(f.dir, "checkout"))].map((e) => e.name),
      ["helm.config.json"],
    );
    for (let i = 0; i < CONFIG_BACKUPS_KEPT + 5; i++) {
      applyChange(
        f,
        [{ path: "idleReleaseMinutes", value: i }],
        new Date(
          Date.parse("2026-12-20T11:00:00Z") + i * 1000,
        ),
      );
    }
    const kept = [...Deno.readDirSync(f.backupDir)].map((e) => e.name).sort();
    assertEquals(kept.length, CONFIG_BACKUPS_KEPT);
    // The oldest went first.
    assert(!kept.includes("helm.config.json.2026-12-20T10-00-00-000Z"));
  } finally {
    f.remove();
  }
});

Deno.test("Apply with no config file yet writes one, with nothing to back up", () => {
  const f = files(null);
  try {
    const { backup } = applyChange(f, [{ path: "nameSessions", value: false }]);
    assertEquals(backup, null);
    assertEquals(JSON.parse(Deno.readTextFileSync(f.file)), {
      nameSessions: false,
    });
  } finally {
    f.remove();
  }
});

/** A rig whose host can change a temporary config, counting restarts. */
async function configRig(refuse: string | null = null) {
  const f = files();
  const restarts: boolean[] = [];
  const r = await rig({
    configChange: {
      file: f.file,
      backupDir: f.backupDir,
      baseDir: f.baseDir,
      restart: (now) => {
        restarts.push(now);
        return refuse;
      },
    },
  });
  return { r, f, restarts };
}

const record = (r: Rig, id: string) =>
  r.host.listSessions().find((s) => s.id === id)!;

/** The proposal a session's card shows. */
const proposal = (r: Rig, id: string) => {
  const awaits = record(r, id).awaits;
  return awaits?.kind === "action" ? awaits.approve?.config?.id ?? "" : "";
};

async function proposing(r: Rig, edits: unknown[]) {
  const id = await r.start("turn on the browser");
  const call = await r.driver.tool(id, "propose_config_change", {
    edits,
    reason: "Sessions need a browser to check the page.",
  });
  assertEquals(call.isError, false, call.text);
  assertStringIncludes(call.text, "browser.enabled: false → true");
  r.driver.calls = [];
  r.finish(id, "Proposed turning the browser on.");
  await settle();
  return id;
}

Deno.test("propose_config_change puts an Apply card in Needs you, and writes nothing", async () => {
  const { r, f, restarts } = await configRig();
  try {
    const before = Deno.readTextFileSync(f.file);
    const id = await proposing(r, [{ path: "browser.enabled", value: true }]);
    const after = record(r, id);
    assert(after.awaits?.kind === "action");
    const config = after.awaits.approve?.config;
    assertEquals(config?.diff, [{
      path: "browser.enabled",
      before: "false",
      after: "true",
    }]);
    assertEquals(config?.warnings, [
      "browser gives sessions helm's own web browser.",
    ]);
    assertEquals(
      after.awaits.approve?.detail,
      "Sessions need a browser to check the page.",
    );
    assertEquals(waitsOnYou(after, 0), true);
    assertEquals(asksLabel(after), "Apply a change to helm.config.json?");
    const need = needsFor(r.host.listSessions(), []).find((n) =>
      n.sessionId === id
    );
    assertEquals(need?.kind, "config");
    assertEquals(need?.actions.map((a) => a.id), [
      "apply",
      "apply-now",
      "decline",
    ]);
    assertEquals(Deno.readTextFileSync(f.file), before);
    assertEquals(restarts, []);
  } finally {
    await r.host.stop();
    f.remove();
  }
});

Deno.test("Apply writes, tells the agent as the user, then restarts when idle", async () => {
  const { r, f, restarts } = await configRig();
  try {
    const id = await proposing(r, [{ path: "browser.enabled", value: true }]);
    const receipt = await r.execute({
      kind: "apply-config",
      sessionId: id,
      proposal: proposal(r, id),
    });
    assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
    assertEquals(receipt.result?.restart, "when-idle");
    assert(String(receipt.result?.backup).startsWith(f.backupDir));
    assertEquals(
      JSON.parse(Deno.readTextFileSync(f.file)).browser.enabled,
      true,
    );
    assertEquals(restarts, [false]);
    const given = r.driver.calls.find((c) => c.method === "prompt");
    assert(given?.method === "prompt");
    assertStringIncludes(
      given.input.text,
      "Applied: I changed helm.config.json",
    );
    assertStringIncludes(given.input.text, "once no session is mid-turn");
    r.finish(id, "Thanks.");
    await settle();
    assertEquals(record(r, id).awaits, undefined);
  } finally {
    await r.host.stop();
    f.remove();
  }
});

Deno.test("Apply and restart now asks for the restart now", async () => {
  const { r, f, restarts } = await configRig();
  try {
    const id = await proposing(r, [{ path: "browser.enabled", value: true }]);
    const receipt = await r.execute({
      kind: "apply-config",
      sessionId: id,
      proposal: proposal(r, id),
      now: true,
    });
    assertEquals(receipt.result?.restart, "now");
    assertEquals(restarts, [true]);
  } finally {
    await r.host.stop();
    f.remove();
  }
});

Deno.test("a restart helm cannot do is said, and the change still stands", async () => {
  const { r, f } = await configRig("nothing would start helm again");
  try {
    const id = await proposing(r, [{ path: "browser.enabled", value: true }]);
    const receipt = await r.execute({
      kind: "apply-config",
      sessionId: id,
      proposal: proposal(r, id),
    });
    assertEquals(receipt.result?.restart, "by-hand");
    assertEquals(
      JSON.parse(Deno.readTextFileSync(f.file)).browser.enabled,
      true,
    );
    assert(
      r.host.eventsAfter(id, 0).some((e) =>
        e.kind === "helm.note" && e.text?.includes("could not restart")
      ),
    );
  } finally {
    await r.host.stop();
    f.remove();
  }
});

Deno.test("Apply of a card replaced by a newer proposal is refused", async () => {
  const { r, f, restarts } = await configRig();
  try {
    const id = await proposing(r, [{ path: "browser.enabled", value: true }]);
    const seen = proposal(r, id);
    const again = await r.driver.tool(id, "propose_config_change", {
      edits: [{ path: "allowBypassPermissions", value: true }],
      reason: "x",
    });
    assertEquals(again.isError, false, again.text);
    r.finish(id, "Proposed another.");
    await settle();
    const stale = await r.execute({
      kind: "apply-config",
      sessionId: id,
      proposal: seen,
    });
    assertEquals(stale.status, "failed");
    assertEquals(stale.error?.code, "stale-config-change");
    assertEquals(restarts, []);
    assertEquals(
      JSON.parse(Deno.readTextFileSync(f.file)).allowBypassPermissions,
      undefined,
    );
  } finally {
    await r.host.stop();
    f.remove();
  }
});

Deno.test("a config that moved since the proposal is not applied", async () => {
  const { r, f, restarts } = await configRig();
  try {
    const id = await proposing(r, [{ path: "browser.enabled", value: true }]);
    // Someone turned it on by hand meanwhile.
    Deno.writeTextFileSync(
      f.file,
      JSON.stringify({ port: 4780, browser: { enabled: true } }),
    );
    const receipt = await r.execute({
      kind: "apply-config",
      sessionId: id,
      proposal: proposal(r, id),
    });
    assertEquals(receipt.status, "failed");
    assertStringIncludes(receipt.error?.message ?? "", "propose it again");
    assertEquals(restarts, []);
  } finally {
    await r.host.stop();
    f.remove();
  }
});

Deno.test("only the user applies, and only what the session proposed", async () => {
  const { r, f, restarts } = await configRig();
  try {
    const other = await r.start("other work");
    const none = await r.execute({
      kind: "apply-config",
      sessionId: other,
      proposal: "x",
    });
    assertEquals(none.status, "failed");
    const id = await proposing(r, [{ path: "browser.enabled", value: true }]);
    const agent = await r.execute({
      kind: "apply-config",
      sessionId: id,
      proposal: proposal(r, id),
      issuedBy: `session:${other}`,
    });
    assertEquals(agent.status, "failed");
    assertEquals(agent.error?.code, "not-the-user");
    assertEquals(restarts, []);
    assertEquals(
      JSON.parse(Deno.readTextFileSync(f.file)).browser.enabled,
      false,
    );
  } finally {
    await r.host.stop();
    f.remove();
  }
});

Deno.test("a bad proposal is refused with why, and puts up no card", async () => {
  const { r, f } = await configRig();
  try {
    const id = await r.start("change the port");
    const bad = await r.driver.tool(id, "propose_config_change", {
      edits: [{ path: "port", value: "high" }],
      reason: "x",
    });
    assertEquals(bad.isError, true);
    assertStringIncludes(bad.text, "port must be a whole number");
    const empty = await r.driver.tool(id, "propose_config_change", {
      edits: [],
      reason: "x",
    });
    assertEquals(empty.isError, true);
    r.finish(id, "Done.");
    await settle();
    assertEquals(record(r, id).awaits, undefined);
  } finally {
    await r.host.stop();
    f.remove();
  }
});

Deno.test("without a config to change, the tool is refused", async () => {
  const r = await rig();
  const id = await r.start("x");
  const call = await r.driver.tool(id, "propose_config_change", {
    edits: [{ path: "nameSessions", value: false }],
    reason: "x",
  });
  assertEquals(call.isError, true);
  assertStringIncludes(call.text, "cannot change its config here");
  await r.host.stop();
});

Deno.test("the standing instructions and the orchestrator name propose_config_change", () => {
  const flat = (text: string) => text.replace(/\s+/g, " ");
  assertStringIncludes(
    flat(busInstructions(DEFAULT_BUS_CONFIG)),
    "call propose_config_change",
  );
  assertStringIncludes(
    flat(orchestratorInstructions("/x/helm", true)),
    "call propose_config_change",
  );
});

Deno.test("the deployer restarts for the config once no session is mid-turn", async () => {
  const r = await rig();
  let relaunches = 0;
  let draining = false;
  const deployer = new Deployer({
    host: r.host,
    running: "aaaaaaa",
    supervised: true,
    head: () => "aaaaaaa",
    preflight: () => Promise.resolve(null),
    restart: () => {},
    relaunch: () => relaunches++,
    drain: (on) => draining = on,
  });
  try {
    const id = await r.start("busy");
    assertEquals(deployer.restartForConfig(false), null);
    // Mid-turn: held, and new work drains meanwhile.
    assertEquals(relaunches, 0);
    assertEquals(draining, true);
    r.finish(id, "done");
    await settle();
    assertEquals(relaunches, 1);
    assertStringIncludes(
      deployer.restartForConfig(true) ?? "",
      "already restarting",
    );
  } finally {
    await deployer.stop();
    await r.host.stop();
  }
});

Deno.test("the deployer restarts now when asked, and refuses unsupervised", async () => {
  const r = await rig();
  let relaunches = 0;
  const options = {
    host: r.host,
    running: "aaaaaaa",
    head: () => "aaaaaaa",
    preflight: () => Promise.resolve(null),
    restart: () => {},
    relaunch: () => relaunches++,
  };
  const unsupervised = new Deployer({ ...options, supervised: false });
  const deployer = new Deployer({ ...options, supervised: true });
  try {
    assertStringIncludes(
      unsupervised.restartForConfig(false) ?? "",
      "restart it by hand",
    );
    await r.start("busy");
    assertEquals(deployer.restartForConfig(true), null);
    assertEquals(relaunches, 1);
  } finally {
    await unsupervised.stop();
    await deployer.stop();
    await r.host.stop();
  }
});
