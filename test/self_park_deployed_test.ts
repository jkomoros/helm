import {
  assert,
  assertEquals,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import { homedir } from "node:os";
import { selfParkConfig } from "../src/config.ts";
import { waitLine } from "../src/client/attention.ts";
import type { CheckOutcome, CheckRunner } from "../src/host/lifecycle.ts";
import {
  DEFAULT_SELF_PARK_CONFIG,
  type DeployTarget,
} from "../src/host/waits.ts";
import type { InputOrigin } from "../src/host/types.ts";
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

function withTargets(targets: Record<string, DeployTarget>) {
  return { ...DEFAULT_SELF_PARK_CONFIG, deployTargets: targets };
}

const target = (check: string[], codes = [1, 128]): DeployTarget => ({
  check,
  timeoutSeconds: 30,
  notYetExitCodes: codes,
});

async function git(dir: string, ...args: string[]): Promise<string> {
  const out = await new Deno.Command("git", {
    args: ["-C", dir, ...args],
    env: {
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.com",
    },
  }).output();
  if (!out.success) throw new Error(new TextDecoder().decode(out.stderr));
  return new TextDecoder().decode(out.stdout).trim();
}

Deno.test("selfPark.deployTargets: parsed, defaulted, and refused when wrong", () => {
  const config = selfParkConfig({
    deployTargets: {
      "acme-cloud": {
        check: ["acme", "status", "--has", "{commit}"],
        cwd: "~/Code/app",
      },
    },
  });
  assertEquals(config.deployTargets["acme-cloud"], {
    check: ["acme", "status", "--has", "{commit}"],
    cwd: `${homedir()}/Code/app`,
    timeoutSeconds: 60,
    notYetExitCodes: [1],
  });
  assertEquals(selfParkConfig({}).deployTargets, {});
  assertThrows(
    () => selfParkConfig({ deployTargets: { a: { check: ["true"] } } }),
    Error,
    "must name {commit}",
  );
  assertThrows(
    () => selfParkConfig({ deployTargets: { "a b": { check: ["{commit}"] } } }),
    Error,
    "a name is",
  );
  assertThrows(
    () =>
      selfParkConfig({ deployTargets: { a: { check: ["{commit}"], url: 1 } } }),
    Error,
    "unknown key url",
  );
  assertThrows(
    () =>
      selfParkConfig({
        deployTargets: { a: { check: ["{commit}"], notYetExitCodes: [0] } },
      }),
    Error,
    "notYetExitCodes",
  );
});

Deno.test("deployed is refused with no targets, an unknown one, or a bad commit", async () => {
  const none = await rig();
  const id = await none.start();
  const tools = none.driver.tools.get(id)!;
  const park = tools.find((tool) => tool.name === "park_until")!;
  assertStringIncludes(
    JSON.stringify(park.parameters),
    "none is configured in this helm",
  );
  const refused = await none.driver.tool(id, "park_until", {
    conditions: [{ kind: "deployed", target: "acme-cloud", commit: "abc1234" }],
    summary: "acme-cloud deployed",
  });
  assertEquals(refused.isError, true);
  assertStringIncludes(refused.text, "selfPark.deployTargets");
  await none.host.stop();

  const r = await rig({
    selfPark: withTargets({ "acme-cloud": target(["false", "{commit}"]) }),
  });
  const other = await r.start();
  const listed = r.driver.tools.get(other)!.find((tool) =>
    tool.name === "park_until"
  )!;
  assertStringIncludes(
    JSON.stringify(listed.parameters),
    "the configured targets: acme-cloud",
  );
  const unknown = await r.driver.tool(other, "park_until", {
    conditions: [{ kind: "deployed", target: "elsewhere", commit: "abc1234" }],
    summary: "x",
  });
  assertEquals(unknown.isError, true);
  assertStringIncludes(
    unknown.text,
    "one of the configured deployments: acme-cloud",
  );
  const bad = await r.driver.tool(other, "park_until", {
    conditions: [{
      kind: "deployed",
      target: "acme-cloud",
      commit: "; rm -rf /",
    }],
    summary: "x",
  });
  assertEquals(bad.isError, true);
  assertStringIncludes(bad.text, "7 to 40 hex digits");
  await r.host.stop();
});

Deno.test("deployed: woken once the deployment's history includes the commit", async () => {
  const repo = await Deno.makeTempDir({ prefix: "helm-deployed-" });
  await git(repo, "init", "-q", "-b", "main");
  await git(repo, "commit", "-q", "--allow-empty", "-m", "one");
  const first = await git(repo, "rev-parse", "HEAD");
  await git(repo, "checkout", "-q", "-b", "next");
  await git(repo, "commit", "-q", "--allow-empty", "-m", "two");
  const second = await git(repo, "rev-parse", "HEAD");
  await git(repo, "checkout", "-q", "main");
  // The real check runner, on a git repository standing in for the host.
  const r = await rig({
    selfPark: withTargets({
      "acme-cloud": target([
        "git",
        "-C",
        repo,
        "merge-base",
        "--is-ancestor",
        "{commit}",
        "HEAD",
      ]),
    }),
  });
  const id = await r.start();
  // Already there: not parked.
  const already = await r.driver.tool(id, "park_until", {
    conditions: [{ kind: "deployed", target: "acme-cloud", commit: first }],
    summary: "one deployed",
  });
  assertEquals(already.isError, false, already.text);
  assertStringIncludes(already.text, "Not parked");
  assertEquals(r.host.waitWatch.openOf(id), null);

  const call = await r.driver.tool(id, "park_until", {
    conditions: [{ kind: "deployed", target: "acme-cloud", commit: second }],
    summary: `acme-cloud to deploy ${second.slice(0, 7)}`,
  });
  assertEquals(call.isError, false, call.text);
  assertStringIncludes(
    call.text,
    `acme-cloud has deployed ${
      second.slice(0, 7)
    }: acme-cloud's configured check`,
  );
  r.finish(id, "Parked.");
  await settle();
  r.clock.now += 11 * 60_000;
  await r.host.waitWatch.tick();
  await settle();
  assertEquals(given(r, id).length, 0);
  assert(record(r, id).wait);

  await git(repo, "merge", "-q", "--ff-only", "next");
  r.clock.now += 11 * 60_000;
  await r.host.waitWatch.tick();
  await settle();
  const woke = given(r, id);
  assertEquals(woke.length, 1);
  assertStringIncludes(
    woke[0].text,
    `acme-cloud runs a version with ${second.slice(0, 7)}`,
  );
  await r.host.stop();
  await Deno.remove(repo, { recursive: true });
});

Deno.test("deployed: a failing check is said on the row, not waited out in silence", async () => {
  let outcome: CheckOutcome = {
    code: 1,
    stdout: "",
    stderr: "",
    timedOut: false,
  };
  const ran: string[][] = [];
  const check: CheckRunner = (command) => {
    ran.push(command);
    return Promise.resolve(outcome);
  };
  const r = await rig({
    waitCheck: check,
    selfPark: withTargets({
      "acme-cloud": target(["acme", "has", "{commit}"], [1]),
    }),
  });
  const id = await r.start();
  const call = await r.driver.tool(id, "park_until", {
    conditions: [{
      kind: "deployed",
      target: "acme-cloud",
      commit: "ABC1234DEF",
    }],
    summary: "acme-cloud to deploy abc1234",
  });
  assertEquals(call.isError, false, call.text);
  assertEquals(ran.at(-1), ["acme", "has", "abc1234def"]);
  r.finish(id, "Parked.");
  await settle();

  outcome = {
    code: 2,
    stdout: "",
    stderr: "Reauthenticating...\nERROR: auth expired\n",
    timedOut: false,
  };
  r.clock.now += 11 * 60_000;
  await r.host.waitWatch.tick();
  await settle();
  const wait = record(r, id).wait!;
  assertEquals(wait.problem, "check failing: ERROR: auth expired");
  assertEquals(
    waitLine(wait),
    "waiting: acme-cloud to deploy abc1234 · check failing: ERROR: auth expired",
  );
  assertEquals(given(r, id).length, 0);

  // It recovers, and then is met.
  outcome = { code: 0, stdout: "", stderr: "", timedOut: false };
  r.clock.now += 11 * 60_000;
  await r.host.waitWatch.tick();
  await settle();
  assertStringIncludes(
    given(r, id)[0].text,
    "acme-cloud runs a version with abc1234",
  );
  await r.host.stop();
});
