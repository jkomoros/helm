// A vendor CLI too old for a session's turn: helm pauses the session, lets
// its stale process go, offers the vendor's own update, and resumes the
// session once the binary on disk changes (docs/cli-update.md).
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  type CliBinary,
  type CliPort,
  compareVersions,
  newestBinary,
  parseOutdatedCli,
  parseVersion,
  updateCommand,
} from "../src/host/cli-update.ts";
import type { InputOrigin, ProviderId } from "../src/host/types.ts";
import { acpEvents, codexEvents } from "./fake-driver.ts";
import { cwd, rig, settle } from "./bus-rig.ts";

type Rig = Awaited<ReturnType<typeof rig>>;

const CLAUDE_ERROR = "API Error: 400 Claude Code 2.1.207 does not support " +
  "this model; version 2.1.280 or newer is required. Run 'claude update', " +
  "or update the Claude desktop app, then try again.";

Deno.test("each vendor's too-old error is recognised, with its versions", () => {
  const claude = parseOutdatedCli(CLAUDE_ERROR);
  assertEquals(claude?.running, "2.1.207");
  assertEquals(claude?.required, "2.1.280");
  const codex = parseOutdatedCli(
    "The 'gpt-5.5' model requires a newer version of Codex. Please upgrade " +
      "to the latest app or CLI and try again.",
  );
  assert(codex);
  // A model's number is not the CLI's version.
  assertEquals(codex.running, null);
  const agy = parseOutdatedCli(
    "Your client version is too old. Please update Antigravity to continue.",
  );
  assert(agy);
  assert(parseOutdatedCli("Codex CLI 0.40.0 is out of date; minimum 0.50.0"));
});

Deno.test("other errors are not a CLI too old", () => {
  for (
    const text of [
      "You've hit your usage limit. Resets in 2h.",
      "Context limit reached · /compact",
      "prompt is too long",
      "The agent exited.",
      "API Error: 500 Internal server error",
      "This model is not available on your plan.",
    ]
  ) assertEquals(parseOutdatedCli(text), null, text);
});

Deno.test("a version is read from --version, and the update command named", () => {
  assertEquals(parseVersion("2.1.353 (Claude Code)"), "2.1.353");
  assertEquals(parseVersion("codex-cli 0.80.1"), "0.80.1");
  assertEquals(parseVersion("nothing here"), null);
  assertEquals(
    updateCommand("claude", "/home/alice/.local/bin/claude"),
    "claude update",
  );
  assertEquals(updateCommand("codex", "/usr/local/bin/codex"), null);
});

/** A provider's binary that changes when the test says, or when updated. */
function fakeCli(versions: Partial<Record<ProviderId, string>>) {
  const now = { ...versions };
  const updates: ProviderId[] = [];
  let updateTo: string | null = null;
  const binary = (provider: ProviderId): CliBinary => ({
    executable: `/home/alice/.local/bin/${provider}`,
    resolved: `/home/alice/.local/share/${provider}/${now[provider]}`,
    version: now[provider] ?? null,
    identity: `${now[provider]}|/home/alice/${provider}|0`,
  });
  const port: CliPort = {
    probe: (provider) =>
      Promise.resolve(now[provider] ? binary(provider) : null),
    update: (provider) => {
      updates.push(provider);
      if (updateTo) now[provider] = updateTo;
      return Promise.resolve({ ok: true, output: "Updated" });
    },
  };
  return {
    port,
    updates,
    set: (provider: ProviderId, version: string) => {
      now[provider] = version;
    },
    updatesTo: (version: string) => {
      updateTo = version;
    },
  };
}

const record = (r: Rig, id: string) =>
  r.host.listSessions().find((s) => s.id === id)!;

const given = (r: Rig, id: string) =>
  r.driver.calls.flatMap((call) =>
    call.method === "prompt" && call.id === id
      ? [{ text: call.input.text, origin: call.input.origin as InputOrigin }]
      : []
  );

function tooOld(r: Rig, id: string, text = CLAUDE_ERROR) {
  r.driver.emit(id, {
    type: "result",
    subtype: "success",
    is_error: true,
    result: text,
  });
}

Deno.test("updated under helm already: the stale process is let go and the turn retried, with no tap", async () => {
  const cli = fakeCli({ claude: "2.1.207" });
  const r = await rig({ cli: cli.port });
  await settle();
  const id = await r.start();
  const idle = await r.start("another, idle");
  r.finish(idle, "done");
  // The user updated it in a terminal; helm has not looked since.
  cli.set("claude", "2.1.353");
  tooOld(r, id);
  await settle();
  await r.host.waitWatch.tick();
  await settle();
  const calls = r.driver.calls.filter((call) => call.id === id);
  const released = calls.findIndex((call) => call.method === "release");
  const woke = calls.findLastIndex((call) => call.method === "prompt");
  assert(released >= 0, "its old process was let go");
  assert(woke > released, "and the retry came after, on a fresh one");
  assertStringIncludes(given(r, id).at(-1)!.text, "too old");
  assertStringIncludes(given(r, id).at(-1)!.text, "2.1.353");
  // The idle session's process was started from the old binary too.
  assert(
    r.driver.calls.some((call) =>
      call.method === "release" && call.id === idle
    ),
  );
  assertEquals(record(r, id).wait, undefined);
  assertEquals(r.host.cliAlerts(), []);
  await r.host.stop();
});

Deno.test("too old on disk too: one alert, the update on a tap after helm's own failed, and every paused session resumed", async () => {
  const cli = fakeCli({ claude: "2.1.207" });
  const r = await rig({ cli: cli.port });
  await settle();
  const a = await r.start("one");
  const b = await r.start("two");
  tooOld(r, a);
  tooOld(r, b);
  await settle();
  await r.host.waitWatch.tick();
  await settle();
  const pausedA = record(r, a);
  assertEquals(pausedA.status, "idle");
  assertStringIncludes(pausedA.wait!.summary, "Claude Code is updated");
  // Not in Needs you one by one: the alert asks, once.
  assertEquals(pausedA.wait!.user, false);
  const alerts = r.host.cliAlerts();
  assertEquals(alerts.length, 1);
  assertEquals(alerts[0].sessions, 2);
  assertEquals(alerts[0].running, "2.1.207");
  assertEquals(alerts[0].required, "2.1.280");
  assertEquals(alerts[0].version, "2.1.207");
  assertEquals(alerts[0].update, "claude update");
  assertEquals(alerts[0].resolved, "/home/alice/.local/share/claude/2.1.207");
  assertEquals(given(r, a).length, 0);
  // helm ran the update by itself once, for both stops; it changed nothing.
  assertEquals(cli.updates, ["claude"]);
  assertStringIncludes(alerts[0].failed!, "still 2.1.207");

  cli.updatesTo("2.1.353");
  const receipt = await r.execute({ kind: "update-cli", provider: "claude" });
  assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
  assertEquals(cli.updates, ["claude", "claude"]);
  await settle();
  await r.host.waitWatch.tick();
  await settle();
  for (const id of [a, b]) {
    assertEquals(given(r, id).length, 1, id);
    assertStringIncludes(given(r, id)[0].text, "updated to 2.1.353");
    assertEquals(record(r, id).wait, undefined);
  }
  assertEquals(r.host.cliAlerts(), []);
  await r.host.stop();
});

Deno.test("helm updates a CLI too old by itself, and the paused session resumes with no tap", async () => {
  const cli = fakeCli({ claude: "2.1.207" });
  cli.updatesTo("2.1.353");
  const r = await rig({ cli: cli.port });
  await settle();
  const id = await r.start();
  tooOld(r, id);
  await settle();
  await r.host.waitWatch.tick();
  await settle();
  assertEquals(cli.updates, ["claude"]);
  assertEquals(given(r, id).length, 1);
  assertStringIncludes(given(r, id)[0].text, "updated to 2.1.353");
  assertEquals(r.host.cliAlerts(), []);
  // Another stop soon after does not update again.
  tooOld(r, id);
  await settle();
  assertEquals(cli.updates, ["claude"]);
  await r.host.stop();
});

Deno.test("an update that changes nothing says so, and the sessions stay paused", async () => {
  const cli = fakeCli({ claude: "2.1.207" });
  const r = await rig({ cli: cli.port });
  await settle();
  const id = await r.start();
  tooOld(r, id);
  await settle();
  const receipt = await r.execute({ kind: "update-cli", provider: "claude" });
  assertEquals(receipt.status, "succeeded");
  await r.host.waitWatch.tick();
  await settle();
  assertEquals(given(r, id).length, 0);
  assertStringIncludes(r.host.cliAlerts()[0].failed!, "still 2.1.207");
  await r.host.stop();
});

Deno.test("a second stop on a binary that did not change waits for it to change", async () => {
  // The error names a version the binary on disk is not: one retry, then
  // the pause waits on the binary itself, so it never loops.
  const cli = fakeCli({ claude: "2.1.400" });
  const r = await rig({ cli: cli.port });
  await settle();
  const id = await r.start();
  tooOld(r, id);
  await settle();
  await r.host.waitWatch.tick();
  await settle();
  assertEquals(given(r, id).length, 1);
  tooOld(r, id);
  await settle();
  await r.host.waitWatch.tick();
  await settle();
  assertEquals(given(r, id).length, 1);
  assert(record(r, id).wait);
  // Updated in a terminal: helm's next look sees it.
  cli.set("claude", "2.1.500");
  await r.host.probeClis();
  await r.host.waitWatch.tick();
  await settle();
  assertEquals(given(r, id).length, 2);
  await r.host.stop();
});

Deno.test("a binary updated under helm lets idle processes go, and a working one at its turn's end", async () => {
  const cli = fakeCli({ claude: "2.1.207" });
  const r = await rig({ cli: cli.port });
  await settle();
  const idle = await r.start("idle");
  r.finish(idle, "done");
  const working = await r.start("working");
  await settle();
  cli.set("claude", "2.1.353");
  await r.host.probeClis();
  await settle();
  const released = (id: string) =>
    r.driver.calls.some((call) => call.method === "release" && call.id === id);
  assert(released(idle));
  assert(!released(working));
  r.finish(working, "done");
  await settle();
  assert(released(working));
  await r.host.stop();
});

Deno.test("a message from the user ends the pause and resumes it at once", async () => {
  const cli = fakeCli({ claude: "2.1.207" });
  const r = await rig({ cli: cli.port });
  await settle();
  const id = await r.start();
  tooOld(r, id);
  await settle();
  assert(record(r, id).wait);
  const told = await r.execute({ kind: "prompt", sessionId: id, text: "go" });
  assertEquals(told.status, "succeeded");
  await settle();
  assertEquals(record(r, id).wait, undefined);
  assertEquals(r.host.cliAlerts(), []);
  await r.host.stop();
});

Deno.test("Codex and Antigravity: paused, with no update helm can run", async () => {
  const cli = fakeCli({ codex: "0.40.0", antigravity: "1.0.0" });
  const r = await rig({
    sandbox: false,
    providers: ["codex", "antigravity"],
    cli: cli.port,
  });
  await settle();
  const start = async (provider: string) => {
    const receipt = await r.execute({
      kind: "start",
      trustDirectory: true,
      cwd,
      prompt: "work",
      provider,
    });
    assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
    return receipt.sessionId!;
  };
  const codex = await start("codex");
  r.other("codex").emit(codex, codexEvents.turnStarted(`thread-${codex}`));
  r.other("codex").emit(
    codex,
    codexEvents.turnCompleted(
      `thread-${codex}`,
      "failed",
      "The 'gpt-5.5' model requires a newer version of Codex. Please " +
        "upgrade to the latest app or CLI and try again.",
    ),
  );
  const agy = await start("antigravity");
  r.other("antigravity").emit(
    agy,
    acpEvents.failed("Your client version is too old. Please update."),
  );
  await settle();
  // Codex's error named no version: it waits on the binary changing.
  await r.host.waitWatch.tick();
  await settle();
  assert(record(r, codex).wait?.summary.includes("Codex is updated"));
  assert(record(r, agy).wait?.summary.includes("Antigravity is updated"));
  const alerts = r.host.cliAlerts();
  assertEquals(alerts.map((alert) => alert.update), [null, null]);
  const refused = await r.execute({ kind: "update-cli", provider: "codex" });
  assertEquals(refused.status, "failed");
  cli.set("codex", "0.80.0");
  await r.host.probeClis();
  await r.host.waitWatch.tick();
  await settle();
  assertEquals(record(r, codex).wait, undefined);
  assert(record(r, agy).wait);
  await r.host.stop();
});

Deno.test("of several copies installed, the newest by --version is run", async () => {
  const dir = await Deno.makeTempDir();
  try {
    const versions: Record<string, string | null> = {
      [`${dir}/a`]: "2.1.207",
      [`${dir}/b`]: "2.1.353",
      [`${dir}/c`]: null,
    };
    for (const path of Object.keys(versions)) {
      await Deno.writeTextFile(path, "");
    }
    // The same file twice on PATH is looked at once.
    await Deno.symlink(`${dir}/a`, `${dir}/a2`);
    const looked: string[] = [];
    const probe = (path: string): Promise<CliBinary> => {
      looked.push(path);
      return Promise.resolve({
        executable: path,
        resolved: path,
        version: versions[path] ?? null,
        identity: path,
      });
    };
    const candidates = [`${dir}/a`, `${dir}/a2`, `${dir}/c`, `${dir}/b`];
    assertEquals(await newestBinary(candidates, probe), `${dir}/b`);
    assertEquals(looked, [`${dir}/a`, `${dir}/c`, `${dir}/b`]);
    assertEquals(
      await newestBinary([`${dir}/c`, `${dir}/x`], probe),
      `${dir}/c`,
    );
    assertEquals(await newestBinary([`${dir}/x`], probe), null);
    assert(compareVersions("2.10.0", "2.9.9") > 0);
    assertEquals(compareVersions("1.2.3-beta", "1.2.3"), 0);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});
