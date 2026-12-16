// Which instructions from claims each session was told (item 9), and lines
// a hand-written CLAUDE.md or AGENTS.md already says (item 12).

import { assert, assertEquals } from "@std/assert";
import { join } from "node:path";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import type { Command } from "../src/host/types.ts";
import { parseClientMessage } from "../src/web/protocol.ts";
import {
  alreadySaid,
  handWrittenFiles,
  prepare,
} from "../src/host/claims/handwritten.ts";
import type { ToldEvent } from "../src/host/claims/told.ts";
import { claudeEvents, FakeDriver } from "./fake-driver.ts";

const temps: string[] = [];
function temp(prefix: string): string {
  const dir = Deno.makeTempDirSync({ prefix });
  temps.push(dir);
  return Deno.realPathSync(dir);
}
globalThis.addEventListener("unload", () => {
  for (const dir of temps) Deno.removeSync(dir, { recursive: true });
});

async function rig(cwd: string) {
  const claude = new FakeDriver("claude");
  const codex = new FakeDriver("codex");
  const store = new Store(":memory:");
  const dataDir = temp("helm-told-data-");
  let next = 0;
  const host = new AgentHost({
    store,
    drivers: [claude, codex],
    config: {
      profiles: ["~/.claude"],
      defaultProfile: "~/.claude",
      defaultMode: "auto",
      defaultSandbox: true,
      idleReleaseMinutes: 0,
      dataDir,
      resumeInterrupted: false,
      claims: { agents: false },
    },
    newId: () => `id-${++next}`,
    resolveRepo: (dir) => ({ repoRoot: dir, externalGitDir: "/repo/.git" }),
  });
  await host.start();
  let commands = 0;
  const run = async (command: Record<string, unknown>) => {
    const parsed = parseClientMessage(
      JSON.stringify({
        type: "command",
        command: { id: `c-${++commands}`, ...command },
      }),
      "alice",
    ) as { command: Command };
    return await host.execute(parsed.command);
  };
  const start = async (prompt: string, provider = "claude") => {
    const receipt = await run({
      kind: "start",
      trustDirectory: true,
      cwd,
      prompt,
      provider,
    });
    assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
    return receipt.sessionId!;
  };
  const told = (id: string) =>
    host.eventsAfter(id, 0).filter((event) =>
      event.kind === "helm.instructions"
    ).map((event) => event.native as unknown as ToldEvent);
  return { host, claude, codex, dataDir, run, start, told };
}

// Matching

Deno.test("a line a hand-written file already says is matched, and only then", () => {
  const files = prepare([{
    path: "/repo/CLAUDE.md",
    text: `# Rules

- Work in a git worktree under ~/Code/worktrees, never in the shared
  checkout.
- Number the options you give, so the user can answer by number.
- **Lead** every PR description with \`why\`.

Run deno task check before a commit. Keep commits small.

## Never

- Force push to main.

Things to avoid:

- Rebasing a shared branch.
`,
  }]);
  // The same list item, across a wrapped line, whatever the case and
  // spacing, with or without a final period and the claim's id.
  assertEquals(
    alreadySaid(
      "Work in a git worktree under ~/code/worktrees, never in the shared checkout",
      files,
    ),
    "/repo/CLAUDE.md",
  );
  // Markup must match too.
  assertEquals(
    alreadySaid("Lead every PR description with why.", files),
    null,
  );
  assertEquals(
    alreadySaid("**Lead** every PR description with `why`", files),
    "/repo/CLAUDE.md",
  );
  assertEquals(
    alreadySaid(
      "Number the options you give, so the user can answer by number. [number-the-options]",
      files,
    ),
    "/repo/CLAUDE.md",
  );
  // One sentence of a paragraph.
  assertEquals(alreadySaid("Keep commits small.", files), "/repo/CLAUDE.md");
  // Part of an item, or a reworded one, is a different text.
  assertEquals(alreadySaid("Never in the shared checkout.", files), null);
  assertEquals(alreadySaid("Number the options you give.", files), null);
  assertEquals(
    alreadySaid("Lead a PR description with why the change matters", files),
    null,
  );
  // Under a negative heading, or a lead-in that avoids it.
  assertEquals(alreadySaid("Force push to main.", files), null);
  assertEquals(alreadySaid("Rebasing a shared branch.", files), null);
  // Something else.
  assertEquals(alreadySaid("Number your commits.", files), null);
});

Deno.test("only the files the provider loads for the directory are read, none in a login directory", () => {
  const repo = temp("helm-told-repo-");
  Deno.mkdirSync(join(repo, ".git"));
  Deno.mkdirSync(join(repo, "sub", "deeper"), { recursive: true });
  Deno.mkdirSync(join(repo, ".claude"));
  Deno.writeTextFileSync(join(repo, "CLAUDE.md"), "top");
  Deno.writeTextFileSync(join(repo, "AGENTS.md"), "agents");
  Deno.writeTextFileSync(join(repo, "sub", "CLAUDE.md"), "sub");
  Deno.writeTextFileSync(join(repo, "sub", "deeper", "CLAUDE.md"), "deeper");
  Deno.writeTextFileSync(join(repo, ".claude", "CLAUDE.md"), "profile");
  const cwd = join(repo, "sub");
  const claude = handWrittenFiles({ cwd, provider: "claude" }, [
    join(repo, ".claude"),
  ]).filter((file) => file.path.startsWith(repo));
  assertEquals(claude.map((file) => file.text), ["top", "sub"]);
  const codex = handWrittenFiles({ cwd, provider: "codex" }, []);
  assertEquals(codex.map((file) => file.text), ["agents"]);
});

// Item 12, in the host

Deno.test("a session is not told a line its CLAUDE.md already says, and the file is left alone", async () => {
  const cwd = temp("helm-told-cwd-");
  const handWritten = "# Mine\n\nNumber the options you give.\n";
  Deno.writeTextFileSync(join(cwd, "CLAUDE.md"), handWritten);
  const before = Deno.statSync(join(cwd, "CLAUDE.md")).mtime;
  const { host, claude, dataDir, run, start, told } = await rig(cwd);
  await run({
    kind: "claim-add",
    text: "Number the options you give.",
    reach: "inward",
  });
  await run({
    kind: "claim-add",
    text: "Lead a PR with why.",
    reach: "inward",
  });
  const id = await start("hello");
  const call = claude.calls.find((call) => call.method === "startSession")!;
  const given = call.input.instructions ?? "";
  assert(given.includes("Lead a PR with why."));
  assert(!given.includes("Number the options"), given);
  assertEquals(Deno.readTextFileSync(join(cwd, "CLAUDE.md")), handWritten);
  assertEquals(Deno.statSync(join(cwd, "CLAUDE.md")).mtime, before);
  // Visible: in the file, on the page, and in the session's log.
  const file = Deno.readTextFileSync(
    join(dataDir, "claims", "instructions.md"),
  );
  assert(file.includes("Left out where a hand-written file already says"));
  assert(file.includes(`[number-the-options-you-give] Number the options`));
  assert(file.includes(join(cwd, "CLAUDE.md")));
  const [note] = host.claims().dropped;
  assertEquals(note.cwd, cwd);
  assertEquals(note.lines[0].claimId, "number-the-options-you-give");
  assertEquals(told(id)[0].dropped, [{
    claimId: "number-the-options-you-give",
    path: join(cwd, "CLAUDE.md"),
  }]);
  await host.stop();
});

// Item 9, in the host

Deno.test("each start and resume records which instructions the session was told", async () => {
  const cwd = temp("helm-told-cwd-");
  const { host, claude, run, start, told } = await rig(cwd);
  await run({
    kind: "claim-add",
    text: "Lead a PR with why.",
    reach: "inward",
  });
  const id = await start("hello");
  const [first] = told(id);
  assertEquals(first.how, "start");
  assertEquals(first.claimIds, ["lead-a-pr-with-why"]);
  const given = claude.calls.find((call) => call.method === "startSession")!
    .input.instructions!;
  assert(given.includes("Lead a PR with why."));
  claude.emit(id, claudeEvents.init());
  claude.emit(id, claudeEvents.result("done"));
  // The process ends; the next message resumes it with what holds now.
  claude.close(id);
  await run({
    kind: "claim-add",
    text: "Number the options you give.",
    reach: "inward",
  });
  await run({ kind: "prompt", sessionId: id, text: "go on" });
  const resumed = told(id).at(-1)!;
  assertEquals(resumed.how, "resume");
  assertEquals(resumed.claimIds.length, 2);
  assert(resumed.revision !== first.revision);
  // Nothing was sent but the prompt: a new process reads its system prompt.
  assertEquals(
    claude.calls.filter((call) => call.method === "prompt").length,
    1,
  );
  await host.stop();
});

Deno.test("a running session is told on helm's channel when its instructions change, once", async () => {
  const cwd = temp("helm-told-cwd-");
  const { host, claude, run, start, told } = await rig(cwd);
  await run({
    kind: "claim-add",
    text: "Lead a PR with why.",
    reach: "inward",
  });
  const id = await start("hello");
  claude.emit(id, claudeEvents.init());
  claude.emit(id, claudeEvents.result("done"));
  await run({
    kind: "claim-add",
    text: "Number the options you give.",
    reach: "inward",
  });
  await run({ kind: "prompt", sessionId: id, text: "go on" });
  const prompts = claude.calls.filter((call) => call.method === "prompt");
  assertEquals(prompts.length, 2);
  const [note, input] = prompts;
  assert(note.method === "prompt" && input.method === "prompt");
  assertEquals(note.input.quiet, true);
  assertEquals(note.input.origin, { kind: "system", reason: "instructions" });
  assert(note.input.text.includes("Number the options you give."));
  assert(note.input.text.includes("grant nothing"));
  assertEquals(input.input.text, "go on");
  const last = told(id).at(-1)!;
  assertEquals(last.how, "note");
  assertEquals(last.claimIds.length, 2);
  // Not the user's words: no prompt of theirs, so nothing read for steers.
  const typed = host.eventsAfter(id, 0).filter((event) =>
    event.kind === "helm.prompt"
  );
  assertEquals(typed.map((event) => event.text), ["hello", "go on"]);
  // Told once: the next message comes alone.
  await run({ kind: "prompt", sessionId: id, text: "and again" });
  assertEquals(
    claude.calls.filter((call) => call.method === "prompt").length,
    3,
  );
  // Held again: told that none applies any more.
  for (const claimId of ["lead-a-pr-with-why", "number-the-options-you-give"]) {
    const result = await run({
      kind: "claim-update",
      claimId,
      action: "hold",
    });
    assertEquals(result.status, "succeeded", JSON.stringify(result));
  }
  await run({ kind: "prompt", sessionId: id, text: "last" });
  const withdrawn = claude.calls.filter((call) => call.method === "prompt")
    .at(-2)!;
  assert(withdrawn.method === "prompt");
  assert(withdrawn.input.text.includes("None of them applies"));
  assertEquals(told(id).at(-1)!.claimIds, []);
  await host.stop();
});

Deno.test("a provider that takes no quiet note keeps what it has, and the log says so once", async () => {
  const cwd = temp("helm-told-cwd-");
  const { host, codex, run, start, told } = await rig(cwd);
  const id = await start("hello", "codex");
  // No claim reaches it: no record, which says it was told none.
  assertEquals(told(id), []);
  await run({
    kind: "claim-add",
    text: "Lead a PR with why.",
    reach: "inward",
  });
  await run({ kind: "prompt", sessionId: id, text: "go on" });
  await run({ kind: "prompt", sessionId: id, text: "and again" });
  const events = told(id);
  assertEquals(events.map((event) => event.how), ["kept"]);
  assertEquals(events[0].claimIds, []);
  assert(events[0].pending && events[0].pending !== events[0].revision);
  // At its next start it is given them, and that is recorded.
  codex.close(id);
  await run({ kind: "prompt", sessionId: id, text: "later" });
  const last = told(id).at(-1)!;
  assertEquals(last.how, "resume");
  assertEquals(last.revision, events[0].pending);
  await host.stop();
});

Deno.test("a running session told no claims is told of the first that reaches it", async () => {
  const cwd = temp("helm-told-cwd-");
  const { host, claude, run, start, told } = await rig(cwd);
  const id = await start("hello");
  claude.emit(id, claudeEvents.init());
  claude.emit(id, claudeEvents.result("done"));
  assertEquals(told(id), []);
  await run({
    kind: "claim-add",
    text: "Lead a PR with why.",
    reach: "inward",
  });
  await run({ kind: "prompt", sessionId: id, text: "go on" });
  const [note] = claude.calls.filter((call) => call.method === "prompt");
  assert(note.method === "prompt" && note.input.quiet === true);
  assert(note.input.text.includes("Lead a PR with why."));
  assertEquals(told(id).map((event) => event.how), ["note"]);
  await host.stop();
});

Deno.test("nothing in a comment, and nothing after a narrowing lead-in in its section, counts", () => {
  const said = (text: string, line: string) =>
    alreadySaid(line, prepare([{ path: "/repo/CLAUDE.md", text }]));
  assertEquals(
    said("<!--\nSquash every merge.\n-->\n", "Squash every merge."),
    null,
  );
  assertEquals(
    said("Text <!-- Squash every merge. -->\n", "Squash every merge."),
    null,
  );
  assertEquals(
    said("When releasing:\n\nSquash every merge.\n", "Squash every merge."),
    null,
  );
  // A new section starts clear.
  assertEquals(
    said(
      "When releasing:\n\nTag it.\n\n## Merging\n\nSquash every merge.\n",
      "Squash every merge.",
    ),
    "/repo/CLAUDE.md",
  );
});
