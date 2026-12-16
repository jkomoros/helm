import { assertEquals } from "@std/assert";
import {
  ago,
  DetailsPreference,
  pullBadges,
  splitPulls,
} from "../src/client/details.ts";
import { contextRemaining } from "../src/client/session-model.ts";
import { AgentHost } from "../src/host/host.ts";
import {
  MAX_AGE_MS,
  PullFinder,
  pullFrom,
  pullLinks,
  type RunResult,
  sessionPullLinks,
  summarizeChecks,
} from "../src/host/pulls.ts";
import {
  normalizeClaudeEvent,
  normalizeCodexEvent,
} from "../src/host/normalize.ts";
import type { EventRecord } from "../src/host/types.ts";
import { Store } from "../src/host/store.ts";
import type { PullSummary } from "../src/host/types.ts";
import { claudeEvents, codexEvents, FakeDriver } from "./fake-driver.ts";
import { parseClientMessage } from "../src/web/protocol.ts";

const URL_A = "https://github.com/me/repo/pull/12";
const URL_B = "https://github.com/me/other/pull/3";
const URL_C = "https://github.com/me/third/pull/7";

const ghPull = (url: string, extra: Record<string, unknown> = {}) => ({
  number: Number(url.split("/").pop()),
  title: `Pull ${url}`,
  url,
  state: "OPEN",
  isDraft: false,
  reviewDecision: "",
  mergeable: "MERGEABLE",
  statusCheckRollup: [],
  headRefName: "feature",
  updatedAt: "2026-12-15T10:00:00Z",
  ...extra,
});

/** A gh and git that answer from a table, and record what they were asked. */
function fakeRun(answers: {
  branch?: string;
  defaultBranch?: string | null;
  list?: unknown[] | RunResult;
  view?: Record<string, unknown>;
}) {
  const calls: string[] = [];
  const ok = (stdout: string): RunResult => ({ ok: true, stdout, stderr: "" });
  const run = (program: "gh" | "git", args: string[]) => {
    calls.push(`${program} ${args.join(" ")}`);
    if (program === "git" && args.at(-1) === "HEAD") {
      return Promise.resolve(ok(`${answers.branch ?? "feature"}\n`));
    }
    if (program === "git") {
      return Promise.resolve(
        answers.defaultBranch === null
          ? { ok: false, stdout: "", stderr: "fatal" }
          : ok(`origin/${answers.defaultBranch ?? "main"}\n`),
      );
    }
    if (args[1] === "list") {
      const list = answers.list ?? [];
      return Promise.resolve(
        Array.isArray(list) ? ok(JSON.stringify(list)) : list,
      );
    }
    const found = answers.view?.[args[2]];
    return Promise.resolve(
      found
        ? ok(JSON.stringify(found))
        : { ok: false, stdout: "", stderr: "GraphQL: Could not resolve" },
    );
  };
  return { run, calls };
}

Deno.test("pull links are found once each, in the order given", () => {
  assertEquals(
    pullLinks([
      `made ${URL_A} and https://github.com/me/repo/pull/12/files`,
      `{"text":"see ${URL_B}."}`,
      "https://github.com/me/repo/issues/4",
    ]),
    [URL_A, URL_B],
  );
  assertEquals(pullLinks([`${URL_A} ${URL_B}`], 1), [URL_A]);
});

Deno.test("checks come to one word: any failure, else any pending, else passing", () => {
  const run = (status: string, conclusion: string | null) => ({
    __typename: "CheckRun",
    status,
    conclusion,
  });
  assertEquals(summarizeChecks([]).checks, "none");
  assertEquals(summarizeChecks(undefined).checks, "none");
  assertEquals(
    summarizeChecks([run("COMPLETED", "SUCCESS"), run("COMPLETED", "SKIPPED")]),
    { checks: "passing", passed: 2, failed: 0, pending: 0, failing: [] },
  );
  assertEquals(
    summarizeChecks([
      run("COMPLETED", "SUCCESS"),
      run("IN_PROGRESS", null),
      { __typename: "StatusContext", state: "PENDING" },
    ]),
    { checks: "pending", passed: 1, failed: 0, pending: 2, failing: [] },
  );
  assertEquals(
    summarizeChecks([
      run("IN_PROGRESS", null),
      { __typename: "StatusContext", state: "ERROR" },
    ]).checks,
    "failing",
  );
});

Deno.test("a pull request from gh is made small", () => {
  assertEquals(
    pullFrom(ghPull(URL_A, {
      isDraft: true,
      reviewDecision: "CHANGES_REQUESTED",
      mergeable: "CONFLICTING",
    })),
    {
      number: 12,
      title: `Pull ${URL_A}`,
      url: URL_A,
      repo: "me/repo",
      branch: "feature",
      state: "draft",
      review: "changes-requested",
      conflicting: true,
      checks: "none",
      passed: 0,
      failed: 0,
      failing: [],
      pending: 0,
      updatedAt: "2026-12-15T10:00:00Z",
      mergeCommit: null,
    },
  );
  assertEquals(pullFrom(ghPull(URL_A, { state: "MERGED" }))?.state, "merged");
  assertEquals(
    pullFrom(ghPull(URL_A, { mergeCommit: { oid: "abc1234" } }))?.mergeCommit,
    "abc1234",
  );
  // Only a commit id is taken as one.
  assertEquals(
    pullFrom(ghPull(URL_A, { mergeCommit: { oid: "--exec=x" } }))?.mergeCommit,
    null,
  );
  assertEquals(pullFrom({ title: "no url" }), null);
});

Deno.test("a session's pull requests: its branch's and those its log links, open first", async () => {
  const { run, calls } = fakeRun({
    list: [ghPull(URL_A, { state: "MERGED", updatedAt: "2026-12-14" })],
    view: { [URL_B]: ghPull(URL_B) },
  });
  const finder = new PullFinder(run, () => 1_000_000);
  const details = await finder.details({
    sessionId: "s",
    cwd: "/w",
    linked: () => [URL_A, URL_B],
  });
  assertEquals(details.branch, "feature");
  assertEquals(details.pulls.map((pull) => [pull.url, pull.state]), [
    [URL_B, "open"],
    [URL_A, "merged"],
  ]);
  assertEquals(details.pullsError, null);
  // The one already found from the branch is not looked up again.
  assertEquals(
    calls.filter((call) => call.includes("pr view")).map((call) =>
      call.split(" ")[3]
    ),
    [URL_B],
  );
});

Deno.test("the default branch's pull requests are not the session's", async () => {
  for (
    const [branch, defaultBranch] of [["trunk", "trunk"], ["main", null]] as [
      string,
      string | null,
    ][]
  ) {
    const { run, calls } = fakeRun({ branch, defaultBranch });
    const details = await new PullFinder(run).details({
      sessionId: "s",
      cwd: "/w",
      linked: () => [],
    });
    assertEquals(details.branch, branch);
    assertEquals(details.pulls, []);
    assertEquals(calls.some((call) => call.startsWith("gh")), false);
  }
});

Deno.test("an answer is reused for a while unless a fresh one is asked for", async () => {
  let now = 0;
  const { run, calls } = fakeRun({ list: [ghPull(URL_A)] });
  const finder = new PullFinder(run, () => now);
  const source = { sessionId: "s", cwd: "/w", linked: () => [] };
  const lists = () => calls.filter((call) => call.includes("pr list")).length;
  // Two asks at once share one lookup.
  await Promise.all([finder.details(source), finder.details(source)]);
  assertEquals(lists(), 1);
  now = MAX_AGE_MS - 1;
  await finder.details(source);
  assertEquals(lists(), 1);
  await finder.details(source, true);
  assertEquals(lists(), 2);
  now = 3 * MAX_AGE_MS;
  await finder.details(source);
  assertEquals(lists(), 3);
});

Deno.test("gh missing or logged out is said plainly, and nothing more is tried", async () => {
  const { run, calls } = fakeRun({
    list: {
      ok: false,
      stdout: "",
      stderr: "No such file or directory (os error 2)",
    },
  });
  const details = await new PullFinder(run).details({
    sessionId: "s",
    cwd: "/w",
    linked: () => [URL_B],
  });
  assertEquals(
    details.pullsError,
    "The gh CLI is not installed, so pull requests are not shown.",
  );
  assertEquals(calls.some((call) => call.includes("pr view")), false);

  const loggedOut = fakeRun({
    list: {
      ok: false,
      stdout: "",
      stderr: "To get started with GitHub CLI, please run:  gh auth login",
    },
  });
  assertEquals(
    (await new PullFinder(loggedOut.run).details({
      sessionId: "s",
      cwd: "/w",
      linked: () => [],
    })).pullsError,
    "gh is not logged in to GitHub. Run gh auth login on this Mac.",
  );
});

/** Events as the store would give them back, numbered in order. */
function records(
  provider: "claude" | "codex",
  natives: unknown[],
): EventRecord[] {
  return natives.map((native, index) => ({
    sessionId: "s",
    seq: index + 1,
    ts: "",
    source: "provider",
    ...(provider === "claude"
      ? normalizeClaudeEvent(native)
      : normalizeCodexEvent(native)),
    native,
  }));
}

/** The links `sessionPullLinks` takes from events given oldest first. */
function linksIn(events: EventRecord[]): string[] {
  const calls = new Map(
    events.filter((event) => event.kind !== "tool_result" && event.toolUseId)
      .map((event) => [event.toolUseId!, event]),
  );
  return sessionPullLinks([...events].reverse(), calls);
}

Deno.test("only the agent's words and its gh pr create's output name its pull requests", () => {
  assertEquals(
    linksIn(records("claude", [
      // Files it read or wrote, and the human's prompts, link anything.
      claudeEvents.toolUse("Read", "read", { file_path: "/w/test.ts" }),
      claudeEvents.toolResult("read", `const URL = "${URL_B}";`),
      claudeEvents.toolUse("Write", "write", { content: `see ${URL_B}` }),
      claudeEvents.toolResult("write", `wrote ${URL_B}`),
      claudeEvents.toolUse("WebFetch", "fetch", { url: URL_B }),
      claudeEvents.toolResult("fetch", `changelog: ${URL_B}`),
      { type: "user", message: { role: "user", content: `look at ${URL_B}` } },
      // A script that only quotes the command, and what it printed.
      claudeEvents.toolUse("Bash", "quoted", {
        command: "python3 - <<'EOF'\nprint('run: gh pr view 7')\nEOF",
      }),
      claudeEvents.toolResult("quoted", URL_B),
      // What the agent says, and what gh pr create printed.
      claudeEvents.assistant(`Opened ${URL_A}`),
      claudeEvents.toolUse("Bash", "create", {
        command: "cd /w && gh pr create --fill",
      }),
      claudeEvents.toolResult("create", `${URL_C}\n`),
    ])),
    [URL_C, URL_A],
  );
  assertEquals(
    linksIn(records("codex", [
      codexEvents.command(
        "t",
        "completed",
        "c1",
        "/bin/zsh -lc 'cat x'",
        URL_B,
      ),
      codexEvents.command(
        "t",
        "completed",
        "c2",
        "/bin/zsh -lc 'git push -u origin feature'",
        `remote: ${URL_C}`,
      ),
    ])),
    [URL_C],
  );
});

Deno.test("a link that leads nowhere is left out and spoils nothing else", async () => {
  const { run } = fakeRun({ view: { [URL_B]: ghPull(URL_B) } });
  const details = await new PullFinder(run).details({
    sessionId: "s",
    cwd: "/w",
    linked: () => [URL_A, URL_B],
  });
  assertEquals(details.pulls.map((pull) => pull.url), [URL_B]);
  assertEquals(details.pullsError, null);

  // gh itself failing on the links is said, once.
  const missing: RunResult = {
    ok: false,
    stdout: "",
    stderr: "Failed to spawn 'gh': entity not found",
  };
  const broken = await new PullFinder((program) =>
    program === "git"
      ? Promise.resolve({ ok: true, stdout: "main\n", stderr: "" })
      : Promise.resolve(missing)
  ).details({ sessionId: "s", cwd: "/w", linked: () => [URL_A, URL_B] });
  assertEquals(
    broken.pullsError,
    "The gh CLI is not installed, so pull requests are not shown.",
  );
});

Deno.test("a branch gh cannot find on GitHub is no problem to show", async () => {
  const { run } = fakeRun({
    list: {
      ok: false,
      stdout: "",
      stderr:
        "GraphQL: Could not resolve to a Repository with the name 'me/repo'.",
    },
  });
  const details = await new PullFinder(run).details({
    sessionId: "s",
    cwd: "/w",
    linked: () => [],
  });
  assertEquals(details.pullsError, null);
});

Deno.test("the host finds the links in a session's log, newest first", async () => {
  const cwd = Deno.makeTempDirSync({ prefix: "helm-test-" });
  try {
    const driver = new FakeDriver();
    const seen: string[][] = [];
    const finder = new PullFinder(fakeRun({}).run);
    const original = finder.details.bind(finder);
    finder.details = (source, fresh) => {
      seen.push(source.linked());
      return original(source, fresh);
    };
    const host = new AgentHost({
      store: new Store(":memory:"),
      drivers: [driver],
      config: {
        profiles: ["~/.claude"],
        defaultProfile: "~/.claude",
        defaultMode: "auto",
        defaultSandbox: true,
        idleReleaseMinutes: 0,
      },
      resolveRepo: (dir) => ({ repoRoot: dir, externalGitDir: null }),
      pulls: finder,
    });
    await host.start();
    const receipt = await host.execute({
      id: "start",
      kind: "start",
      trustDirectory: true,
      issuedBy: "local",
      cwd,
      prompt: `look at ${URL_B}`,
    });
    const id = receipt.sessionId!;
    driver.emit(id, claudeEvents.assistant(`Opened ${URL_A}`));
    driver.emit(id, claudeEvents.toolUse("Read", "read", { file_path: "x" }));
    driver.emit(id, claudeEvents.toolResult("read", URL_B));
    driver.emit(
      id,
      claudeEvents.toolUse("Bash", "pr", {
        command: "gh pr view --json url",
      }),
    );
    driver.emit(id, claudeEvents.toolResult("pr", `{"url":"${URL_C}"}`));
    const details = await host.sessionDetails(id);
    assertEquals(details?.sessionId, id);
    // The prompt's link and the file's are not the session's.
    assertEquals(seen, [[URL_C, URL_A]]);
    assertEquals(await host.sessionDetails("nope"), undefined);
    await host.stop();
  } finally {
    Deno.removeSync(cwd, { recursive: true });
  }
});

Deno.test("a page asks for details by session, fresh only when it says so", () => {
  assertEquals(
    parseClientMessage(
      JSON.stringify({ type: "details", sessionId: "s" }),
      "u",
    ),
    { type: "details", sessionId: "s", fresh: false },
  );
  assertEquals(
    parseClientMessage(
      JSON.stringify({ type: "details", sessionId: "s", fresh: true }),
      "u",
    ),
    { type: "details", sessionId: "s", fresh: true },
  );
});

const pull = (changes: Partial<PullSummary>): PullSummary => ({
  number: 1,
  title: "t",
  url: URL_A,
  repo: "me/repo",
  branch: "feature",
  state: "open",
  review: null,
  conflicting: false,
  checks: "none",
  passed: 0,
  failed: 0,
  pending: 0,
  updatedAt: null,
  ...changes,
});

Deno.test("the rail marks an open pull request's checks, review and conflicts", () => {
  const labels = (changes: Partial<PullSummary>) =>
    pullBadges(pull(changes)).map((badge) => `${badge.label}:${badge.tone}`);
  assertEquals(labels({}), ["open:good"]);
  assertEquals(
    labels({
      checks: "failing",
      failed: 1,
      passed: 2,
      review: "review-required",
      conflicting: true,
    }),
    [
      "open:good",
      "1 failing:bad",
      "needs review:pending",
      "conflicts:bad",
    ],
  );
  assertEquals(labels({ state: "draft", checks: "pending", pending: 1 }), [
    "draft:quiet",
    "checks 0/1:pending",
  ]);
  // Once merged, how its checks went no longer matters.
  assertEquals(labels({ state: "merged", checks: "failing", failed: 1 }), [
    "merged:quiet",
  ]);
  assertEquals(
    pullBadges(pull({ checks: "failing", failed: 1, pending: 2 }))[1].title,
    "1 failing, 2 pending",
  );
});

Deno.test("open pull requests are apart from finished ones", () => {
  const split = splitPulls({
    sessionId: "s",
    branch: null,
    pullsError: null,
    checkedAt: "",
    pulls: [
      pull({ number: 1 }),
      pull({ number: 2, state: "merged" }),
      pull({ number: 3, state: "draft" }),
    ],
  });
  assertEquals(split.live.map((p) => p.number), [1, 3]);
  assertEquals(split.done.map((p) => p.number), [2]);
  assertEquals(splitPulls(undefined), { live: [], done: [] });
});

Deno.test("how long ago, in few words", () => {
  const now = Date.parse("2026-12-15T12:00:00Z");
  assertEquals(ago("2026-12-15T11:59:30Z", now), "just now");
  assertEquals(ago("2026-12-15T11:56:00Z", now), "4 min ago");
  assertEquals(ago("2026-12-15T09:00:00Z", now), "3 h ago");
  assertEquals(ago("2026-12-13T12:00:00Z", now), "2 d ago");
});

Deno.test("the rail is open where there is room until the reader chooses", () => {
  const store = new Map<string, string>();
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
  };
  assertEquals(new DetailsPreference(storage, true).open, true);
  assertEquals(new DetailsPreference(storage, false).open, false);
  const preference = new DetailsPreference(storage, true);
  preference.toggle();
  assertEquals(preference.open, false);
  // The choice holds on a wide screen too.
  assertEquals(new DetailsPreference(storage, true).open, false);
  assertEquals(new DetailsPreference(null, true).open, true);
});

Deno.test("the rail says how much context is left once both figures are known", () => {
  const usage = (tokens: number | null, window: number | null) => ({
    tokens,
    window,
    updatedAt: "",
  });
  assertEquals(
    contextRemaining(usage(76_000, 200_000)),
    "124k of 200k tokens left",
  );
  assertEquals(
    contextRemaining(usage(210_000, 200_000)),
    "0 of 200k tokens left",
  );
  assertEquals(contextRemaining(usage(null, 200_000)), null);
  assertEquals(contextRemaining(usage(5000, null)), null);
  assertEquals(contextRemaining(null), null);
});
