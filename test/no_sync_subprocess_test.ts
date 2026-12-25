import { assertEquals } from "@std/assert";

/**
 * helm is one event loop. A program run with `outputSync` (or node's
 * `spawnSync`, `execSync`) stops every session and every page until it
 * exits, and under load that was seconds at a time: a page that hears
 * nothing for four seconds drops its socket (docs/perf.md, 2026-12-25).
 *
 * So the server runs a program and waits for it only where listed here,
 * each with why that is bearable. New code uses `Deno.Command(...).output()`
 * and awaits it. To add to this list, say why it cannot.
 */
const ALLOWED: Record<string, { calls: number; why: string }> = {
  "src/version.ts": {
    calls: 1,
    why: "headCommit: at startup, and once just before a restart from the " +
      "checkout. Anything asked often goes through headWatch.",
  },
  "src/deploy.ts": {
    calls: 2,
    why: "watchHead, once at startup; commitSubjects, once per update tried.",
  },
  "src/host/checkout.ts": {
    calls: 3,
    why: "Quick asks of git (rev-parse, show-ref) by code that reads and " +
      "acts in one step, and the user's own Move to a worktree. What takes " +
      "long or runs on a timer uses gitAsync.",
  },
  "src/host/heal.ts": {
    calls: 1,
    why: "Remaking a session's removed worktree, before a message is " +
      "delivered to it: rare, and the delivery waits on it anyway.",
  },
  "src/host/host.ts": {
    calls: 1,
    why: "resolveRepoWithGit: one rev-parse when a session starts or moves.",
  },
  "src/host/cpu-watch.ts": {
    calls: 1,
    why: "descendants: the pids must be read and signalled in one step, " +
      "when a remote watcher is stopped.",
  },
};

function* files(root: string, dir: string): Generator<string> {
  for (const entry of Deno.readDirSync(root + dir)) {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory) yield* files(root, path);
    else if (path.endsWith(".ts")) yield path;
  }
}

Deno.test("the server waits on a program synchronously only where listed", () => {
  const root = new URL("..", import.meta.url).pathname;
  const found: Record<string, number> = {};
  for (const path of files(root, "src")) {
    // The page runs in a browser, and a backup is a process of its own.
    if (path.startsWith("src/client/") || path.startsWith("src/backup/")) {
      continue;
    }
    const calls = Deno.readTextFileSync(root + path)
      .match(/\b(outputSync|spawnSync|execSync|execFileSync)\s*\(/g)?.length ??
      0;
    if (calls > 0) found[path] = calls;
  }
  assertEquals(
    found,
    Object.fromEntries(
      Object.entries(ALLOWED).map(([path, { calls }]) => [path, calls]),
    ),
    "A synchronous subprocess call was added or removed: see this test's " +
      "comment, and keep its list exact.",
  );
});
