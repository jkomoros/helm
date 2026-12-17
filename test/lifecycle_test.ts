import { assert, assertEquals, assertThrows } from "@std/assert";
import { checksText } from "../src/host/checks.ts";
import { summarizeChecks } from "../src/host/pulls.ts";
import { resolveConfig } from "../src/config.ts";
import {
  changeStages,
  CHECK_REUSE_MS,
  checkEnv,
  type CheckRunner,
  checksFor,
  type HelmOffer,
  helmStages,
  LifecycleChecker,
  lifecycleConfig,
  runCheck,
  stageOfExit,
} from "../src/host/lifecycle.ts";
import type { Runner } from "../src/host/pulls.ts";
import type { MemberLanding, PullSummary } from "../src/host/types.ts";
import { rig } from "./bus-rig.ts";

function pull(more: Partial<PullSummary> = {}): PullSummary {
  return {
    number: 12,
    title: "Work",
    url: "https://github.com/o/r/pull/12",
    repo: "o/r",
    branch: "feature",
    state: "open",
    review: null,
    conflicting: false,
    checks: "passing",
    passed: 3,
    failed: 0,
    pending: 0,
    updatedAt: null,
    ...more,
  };
}

function member(more: Partial<MemberLanding> = {}): MemberLanding {
  return {
    sessionId: "s",
    branch: "feature",
    state: "committed",
    ahead: 2,
    pulls: [],
    ...more,
  };
}

const brief = (stages: { name: string; state: string }[]) =>
  stages.map((stage) => `${stage.name}:${stage.state}`);

Deno.test("stages run PR, CI, landed in order, from pulls and landing", () => {
  assertEquals(changeStages(member({ state: "nothing" })).stages, []);
  assertEquals(
    brief(changeStages(member({ state: "uncommitted" })).stages),
    ["landed:pending"],
  );
  const open = changeStages(
    member({ pulls: [pull({ checks: "pending", pending: 1 })] }),
  );
  assertEquals(brief(open.stages), [
    "PR:pending",
    "CI:pending",
    "landed:pending",
  ]);
  assertEquals(open.stages[2].detail, "2 commits not landed");
  assertEquals([open.landed, open.commit], [false, null]);
  const failing = changeStages(
    member({ pulls: [pull({ checks: "failing", failed: 1 })] }),
  );
  assertEquals(failing.stages[1], {
    name: "CI",
    state: "failed",
    detail: "1 failing",
    url: "https://github.com/o/r/pull/12",
  });
  // Squash-merged: the branch still reads as committed, the PR as merged.
  const merged = changeStages(
    member({ pulls: [pull({ state: "merged", mergeCommit: "abc1234" })] }),
  );
  assertEquals(brief(merged.stages), ["PR:done", "CI:done", "landed:done"]);
  assertEquals([merged.landed, merged.commit], [true, "abc1234"]);
  // Landed by git alone: the branch's head is what landed.
  const local = changeStages(
    member({ state: "landed", ahead: 0, commit: "def5678" }),
  );
  assertEquals(brief(local.stages), ["landed:done"]);
  assertEquals(local.commit, "def5678");
  // The pull request of this branch, not another one linked.
  const two = changeStages(member({
    pulls: [pull({ branch: "other", number: 9 }), pull({ state: "merged" })],
  }));
  assertEquals(two.stages[0].detail, "#12 merged");
  // A merged pull request of another branch the log links does not make
  // uncommitted work read as landed.
  const linked = changeStages(member({
    state: "uncommitted",
    pulls: [pull({ branch: "other", state: "merged", mergeCommit: "abc" })],
  }));
  assertEquals(brief(linked.stages), ["landed:pending"]);
  assertEquals([linked.landed, linked.commit], [false, null]);
  assertEquals(
    brief(changeStages(member({ branch: null, pulls: [pull()] })).stages),
    ["landed:pending"],
  );
});

Deno.test("a repository with no CI shows no CI stage", () => {
  const { stages } = changeStages(
    member({ pulls: [pull({ checks: "none", passed: 0 })] }),
  );
  assertEquals(brief(stages), ["PR:pending", "landed:pending"]);
});

Deno.test("lifecycle config is read, and bad shapes are refused", () => {
  assertEquals(lifecycleConfig(undefined), {});
  const good = {
    "~/Code/webapp": {
      stages: [
        { name: "deployed", command: ["/bin/true"] },
        {
          name: "active",
          command: ["x", "--y"],
          cwd: "app",
          timeoutSeconds: 5,
        },
      ],
    },
  };
  assertEquals(lifecycleConfig(good), good);
  for (
    const bad of [
      [],
      "webapp",
      { webapp: [] },
      { webapp: { stages: {} } },
      { webapp: { stages: [], extra: 1 } },
      { webapp: { stages: [{ name: "", command: ["x"] }] } },
      { webapp: { stages: [{ name: "x".repeat(30), command: ["x"] }] } },
      { webapp: { stages: [{ name: "deployed", command: "make deploy" }] } },
      { webapp: { stages: [{ name: "deployed", command: [] }] } },
      { webapp: { stages: [{ name: "deployed", command: ["x", 3] }] } },
      { webapp: { stages: [{ name: "d", command: ["x"], shell: true }] } },
      {
        webapp: { stages: [{ name: "d", command: ["x"], timeoutSeconds: 0 }] },
      },
      {
        webapp: {
          stages: [{ name: "d", command: ["x"], timeoutSeconds: 61 }],
        },
      },
      { webapp: { stages: [{ name: "d", command: ["x"], cwd: 4 }] } },
      { webapp: { stages: [{ name: "d", command: ["./scripts/x"] }] } },
    ]
  ) {
    assertThrows(() => lifecycleConfig(bad), Error, "lifecycle");
  }
  // And through the whole config.
  assertThrows(
    () => resolveConfig({ profiles: ["~/.claude"], lifecycle: [] }, "/tmp"),
    Error,
    "lifecycle",
  );
  assertEquals(
    resolveConfig({ profiles: ["~/.claude"] }, "/tmp").lifecycle,
    {},
  );
});

Deno.test("a repository's checks are found by path or its origin's GitHub name", () => {
  const stages = [{ name: "deployed", command: ["x"] }];
  const home = "/Users/me";
  assertEquals(
    checksFor(
      { "~/Code/webapp": { stages } },
      "/Users/me/Code/webapp",
      null,
      home,
    ),
    stages,
  );
  // Not by a folder's name, which any directory could share.
  assertEquals(
    checksFor({ webapp: { stages } }, "/a/webapp", null, home),
    null,
  );
  for (
    const origin of [
      "git@github.com:bob/webapp.git",
      "https://github.com/bob/webapp",
      "https://github.com/Bob/Webapp.git",
    ]
  ) {
    assertEquals(
      checksFor({ "bob/webapp": { stages } }, "/a/w", origin, home),
      stages,
    );
  }
  assertEquals(
    checksFor({ "bob/webapp": { stages } }, "/a/w", "/local/bare.git", home),
    null,
  );
});

Deno.test("exit 0 is done, 1 is pending, anything else failed, a timeout failed", () => {
  const run = (code: number | null, stdout = "", timedOut = false) =>
    stageOfExit("deployed", { code, stdout, timedOut });
  assertEquals(run(0, "\n v1.4.2 installed \nmore"), {
    name: "deployed",
    state: "done",
    detail: "v1.4.2 installed",
  });
  assertEquals(run(1).state, "pending");
  assertEquals(run(1).detail, null);
  assertEquals(run(2), {
    name: "deployed",
    state: "failed",
    detail: "exited 2",
  });
  assertEquals(run(null).state, "failed");
  assertEquals(run(0, "half", true), {
    name: "deployed",
    state: "failed",
    detail: "timed out: half",
  });
  assertEquals(
    stageOfExit("d", { code: null, stdout: "", timedOut: false, error: "nope" })
      .state,
    "failed",
  );
});

Deno.test("a check that outlasts its time is killed and failed", async () => {
  const started = Date.now();
  const outcome = await runCheck(["sleep", "30"], {
    cwd: "/",
    env: { PATH: "/bin:/usr/bin" },
    timeoutMs: 200,
  });
  assert(outcome.timedOut);
  assert(Date.now() - started < 10_000);
  assertEquals(stageOfExit("deployed", outcome).state, "failed");
  const missing = await runCheck(["/no/such/program"], {
    cwd: "/",
    env: {},
    timeoutMs: 1000,
  });
  assertEquals(stageOfExit("deployed", missing).state, "failed");
});

Deno.test("a check's environment carries the commit and the repo, and no secrets", async () => {
  const env = checkEnv(
    {
      PATH: "/bin",
      HOME: "/Users/me",
      ANTHROPIC_API_KEY: "sk-secret",
      CLAUDE_CODE_ENTRYPOINT: "x",
      CLAUDECODE: "1",
    },
    "abc1234",
    "/repo",
  );
  assertEquals(env, {
    PATH: "/bin",
    HOME: "/Users/me",
    HELM_COMMIT: "abc1234",
    HELM_REPO: "/repo",
  });
  // And for real: only what is given reaches the program.
  const outcome = await runCheck(["/usr/bin/env"], {
    cwd: "/",
    env: { HELM_COMMIT: "abc1234" },
    timeoutMs: 5000,
  });
  assertEquals(outcome.stdout.trim(), "HELM_COMMIT=abc1234");
});

Deno.test("each check runs once per repo and commit in a window, and not before landing", async () => {
  let now = 0;
  const calls: {
    command: string[];
    cwd: string;
    env: Record<string, string>;
  }[] = [];
  const fake: CheckRunner = (command, options) => {
    calls.push({ command, cwd: options.cwd, env: options.env });
    return Promise.resolve({ code: 0, stdout: "ok\n", timedOut: false });
  };
  const checker = new LifecycleChecker(fake, () => now, () => ({
    HOME: "/Users/me",
    ANTHROPIC_AUTH_TOKEN: "t",
  }));
  const checks = [
    { name: "deployed", command: ["~/bin/installed", "--quiet"] },
    { name: "active", command: ["x"], cwd: "app" },
  ];
  assertEquals(
    brief(await checker.stages(checks, "/repo", null)),
    ["deployed:pending", "active:pending"],
  );
  assertEquals(calls.length, 0);
  const [first] = await Promise.all([
    checker.stages(checks, "/repo", "abc"),
    checker.stages(checks, "/repo", "abc"),
  ]);
  assertEquals(brief(first), ["deployed:done", "active:done"]);
  assertEquals(calls.length, 2);
  assertEquals(calls[0].command, ["/Users/me/bin/installed", "--quiet"]);
  assertEquals(calls[1].cwd, "/repo/app");
  assertEquals(calls[0].env, {
    HOME: "/Users/me",
    HELM_COMMIT: "abc",
    HELM_REPO: "/repo",
  });
  now += CHECK_REUSE_MS - 1;
  await checker.stages(checks, "/repo", "abc");
  assertEquals(calls.length, 2);
  await checker.stages(checks, "/repo", "def");
  assertEquals(calls.length, 4);
  now += 2;
  await checker.stages(checks, "/repo", "abc");
  assertEquals(calls.length, 6);
});

Deno.test("helm's own deployed and active come from what helm runs and has on offer", async () => {
  const asked: string[][] = [];
  // "live2" and "next" have the landed commit; "live1" and "old" do not.
  const git: Runner = (_program, args) => {
    asked.push(args);
    return Promise.resolve({
      ok: args[3] === "live2" || args[3] === "next",
      stdout: "",
      stderr: "",
    });
  };
  const states = async (
    commit: string | null,
    live: string | null,
    offer: HelmOffer | null = null,
  ) => brief(await helmStages(git, "/helm", commit, live, offer));
  assertEquals(await states(null, "live"), [
    "deployed:pending",
    "active:pending",
  ]);
  assertEquals(await states("abc", null), [
    "deployed:pending",
    "active:pending",
  ]);
  assertEquals(await states("abc", "abc"), ["deployed:done", "active:done"]);
  assertEquals(await states("abc", "live1"), [
    "deployed:pending",
    "active:pending",
  ]);
  assertEquals(asked[0], ["merge-base", "--is-ancestor", "abc", "live1"]);
  assertEquals(await helmStages(git, "/helm", "abc", "live2"), [
    { name: "deployed", state: "done", detail: "running live2" },
    { name: "active", state: "done", detail: "running live2" },
  ]);
  // Checked and on offer: deployed, active once helm restarts onto it.
  assertEquals(
    await helmStages(git, "/helm", "abc", "live1", {
      commit: "next",
      problem: null,
    }),
    [
      { name: "deployed", state: "done", detail: "next ready" },
      { name: "active", state: "pending", detail: "waits on a restart" },
    ],
  );
  assertEquals(
    await states("abc", "live1", {
      commit: "next",
      problem: null,
      checking: true,
    }),
    ["deployed:pending", "active:pending"],
  );
  // Refused by its checks: failed, with the first line of why.
  assertEquals(
    (await helmStages(git, "/helm", "abc", "live1", {
      commit: "next",
      problem: "deno check failed\nmore",
    }))[0],
    {
      name: "deployed",
      state: "failed",
      detail: "next refused: deno check failed",
    },
  );
  // Not tried, for a checkout with changes: nothing of the change failed.
  assertEquals(
    await states("abc", "live1", {
      commit: "next",
      problem: "helm's checkout has changes",
      dirty: true,
    }),
    ["deployed:pending", "active:pending"],
  );
  // An offer that does not have the change says nothing of it.
  assertEquals(
    await states("abc", "live1", { commit: "old", problem: "broken" }),
    ["deployed:pending", "active:pending"],
  );
});

/** git and gh as a squash-merged branch in a worktree of `root` sees them. */
function fakeRepo(root: string, merged: boolean): Runner {
  return (program, args) => {
    const ok = (stdout: string) =>
      Promise.resolve({ ok: true, stdout, stderr: "" });
    const line = args.join(" ");
    if (program === "gh") {
      return ok(JSON.stringify([{
        number: 7,
        title: "Work",
        url: "https://github.com/o/helm/pull/7",
        state: merged ? "MERGED" : "OPEN",
        isDraft: false,
        statusCheckRollup: [],
        headRefName: "feature",
        mergeCommit: merged ? { oid: "aaaa1111" } : null,
      }]));
    }
    if (line === "rev-parse --show-toplevel --abbrev-ref HEAD") {
      return ok(`${root}/wt\nfeature\n`);
    }
    if (line === "rev-parse --abbrev-ref HEAD") return ok("feature\n");
    if (line === "rev-parse --abbrev-ref origin/HEAD") {
      return ok("origin/main\n");
    }
    if (line.startsWith("worktree list")) return ok(`worktree ${root}\n`);
    if (line.startsWith("rev-parse --path-format")) {
      return ok(`${root}/.git\n${root}/.git/worktrees/wt\n`);
    }
    if (line === "status --porcelain") return ok("");
    if (line === "rev-parse HEAD") return ok("main0000\n");
    if (line.startsWith("rev-list --count")) return ok("1\n");
    if (line.startsWith("merge-base --is-ancestor")) {
      return Promise.resolve({ ok: false, stdout: "", stderr: "" });
    }
    return Promise.resolve({ ok: false, stdout: "", stderr: "unexpected" });
  };
}

Deno.test("the overview's landing carries each change's lifecycle", async () => {
  const runs: string[][] = [];
  const checker = new LifecycleChecker((command, options) => {
    runs.push([...command, options.env.HELM_COMMIT]);
    return Promise.resolve({
      code: command[0] === "deployed-check" ? 0 : 1,
      stdout: "v2 installed\n",
      timedOut: false,
    });
  });
  const r = await rig({
    run: fakeRepo("/code/helm", true),
    checker,
    lifecycle: {
      "/code/helm": {
        stages: [
          { name: "deployed", command: ["deployed-check"] },
          { name: "active", command: ["active-check"] },
        ],
      },
    },
  });
  const id = await r.start();
  const landing = await r.host.familyLanding(id);
  assertEquals(landing!.members[0].lifecycle, [
    {
      name: "PR",
      state: "done",
      detail: "#7 merged",
      url: "https://github.com/o/helm/pull/7",
    },
    { name: "landed", state: "done", detail: null },
    { name: "deployed", state: "done", detail: "v2 installed" },
    { name: "active", state: "pending", detail: "v2 installed" },
  ]);
  assertEquals(runs, [
    ["deployed-check", "aaaa1111"],
    ["active-check", "aaaa1111"],
  ]);
  await r.host.stop();
});

Deno.test("helm's own repository has deployed built in, and nothing runs before landing", async () => {
  const runs: string[][] = [];
  const checker = new LifecycleChecker((command) => {
    runs.push(command);
    return Promise.resolve({ code: 0, stdout: "", timedOut: false });
  });
  const open = await rig({
    run: fakeRepo("/code/helm", false),
    checker,
    helmDir: "/code/helm",
    liveCommit: () => "live",
  });
  const id = await open.start();
  const before = await open.host.familyLanding(id);
  assertEquals(brief(before!.members[0].lifecycle!), [
    "PR:pending",
    "landed:pending",
    "deployed:pending",
    "active:pending",
  ]);
  await open.host.stop();
  const landed = await rig({
    run: fakeRepo("/code/helm", true),
    checker,
    helmDir: "/code/helm",
    liveCommit: () => "aaaa1111",
  });
  const again = await landed.start();
  const after = await landed.host.familyLanding(again);
  assertEquals(brief(after!.members[0].lifecycle!), [
    "PR:done",
    "landed:done",
    "deployed:done",
    "active:done",
  ]);
  assertEquals(runs, []);
  await landed.host.stop();
});

Deno.test("CI reads as progress while it runs, and names what failed", () => {
  const base = { passed: 0, failed: 0, pending: 0, failing: [] as string[] };
  assertEquals(checksText({ ...base, checks: "none" }), "");
  assertEquals(
    checksText({ ...base, checks: "pending", passed: 3, pending: 27 }),
    "checks 3/30",
  );
  assertEquals(
    checksText({ ...base, checks: "passing", passed: 30 }),
    "30 passed",
  );
  assertEquals(
    checksText({
      ...base,
      checks: "failing",
      passed: 20,
      failed: 5,
      pending: 5,
      failing: ["lint", "e2e", "unit", "types", "docs"],
    }),
    "5 failing: lint, e2e, unit +2 · 25/30",
  );
  assertEquals(
    checksText({ ...base, checks: "failing", failed: 1, failing: ["lint"] }),
    "1 failing: lint",
  );
});

Deno.test("a failed check is named from its run's name or its status's context", () => {
  const summary = summarizeChecks([
    { status: "COMPLETED", conclusion: "FAILURE", name: "lint" },
    { state: "ERROR", context: "ci/deploy" },
    { status: "IN_PROGRESS", name: "e2e" },
    { status: "COMPLETED", conclusion: "SUCCESS", name: "unit" },
  ]);
  assertEquals(summary.failing, ["lint", "ci/deploy"]);
  assertEquals([summary.passed, summary.failed, summary.pending], [1, 2, 1]);
});
