// Devil's-advocate review of branch claims-instructions (items 9 and 12).
// Each test here states what should hold and failed on the branch, before
// its fix, because of the finding it names.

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

const said = (file: string, line: string) =>
  alreadySaid(line, prepare([{ path: "/repo/CLAUDE.md", text: file }]));

// Finding 1: the in-order match ignores negation. A line whose words appear
// in order anywhere in the file is dropped, even when the file says the
// opposite ("Never commit directly to main" drops "Commit directly to main").
Deno.test({
  name: "review F1: a line the file forbids is not dropped (in-order match)",
  fn() {
    assertEquals(
      said("- Never commit directly to main.\n", "Commit directly to main."),
      null,
    );
    assertEquals(
      said("Don't use npm here; use deno.\n", "Use npm."),
      null,
    );
  },
});

// Finding 2: a "Don't" heading over a list. The negation lives in the
// heading, a sentence of its own, so the list item reads as a positive
// steer, and a claim that says to do it is dropped.
Deno.test({
  name: 'review F2: a line under a "Don\'t" heading is not taken as said',
  fn() {
    assertEquals(
      said(
        "## Don't\n\n- Commit to main directly.\n- Skip the tests.\n",
        "Commit to main directly.",
      ),
      null,
    );
  },
});

// Finding 3: words as a bag. Coverage ignores order and roles, so a line
// that reverses the file's preference is dropped.
Deno.test({
  name: "review F3: a reversed preference is not taken as said",
  fn() {
    assertEquals(
      said("Prefer tabs over spaces.\n", "Prefer spaces over tabs."),
      null,
    );
  },
});

// Finding 4: the negation check only asks whether the sentence has the same
// negation words somewhere, not on the same clause.
Deno.test({
  name: "review F4: a negation on another clause does not make a match",
  fn() {
    assertEquals(
      said(
        "Never push to main, and run the tests first.\n",
        "Never run the tests first.",
      ),
      null,
    );
  },
});

// Finding 5: the 80% threshold lets one differing word of five through,
// including the number that is the whole point of the steer.
Deno.test({
  name: "review F5: a different number is a different steer",
  fn() {
    assertEquals(
      said("Keep lines under 100 columns.\n", "Keep lines under 80 columns."),
      null,
    );
  },
});

// Finding 6: a condition in the file is lost. "When a test fails, stop and
// tell the user" holds "stop and tell the user" in order, so the
// unconditional claim is dropped and the agent only has the narrower rule.
Deno.test({
  name: "review F6: a conditional rule does not say the unconditional one",
  fn() {
    assertEquals(
      said(
        "When a test fails, stop and tell the user.\n",
        "Stop and tell the user.",
      ),
      null,
    );
  },
});

// Finding 7: Codex loads at most one file per directory: AGENTS.override.md
// when it is there, else AGENTS.md. Both are read here, so a line said only
// in the AGENTS.md that Codex skips is dropped.
Deno.test({
  name:
    "review F7: Codex's skipped AGENTS.md beside an override causes no drop",
  fn() {
    const repo = temp("helm-review-repo-");
    Deno.mkdirSync(join(repo, ".git"));
    Deno.writeTextFileSync(join(repo, "AGENTS.override.md"), "override");
    Deno.writeTextFileSync(join(repo, "AGENTS.md"), "agents");
    const codex = handWrittenFiles({ cwd: repo, provider: "codex" }, []);
    assertEquals(codex.map((file) => file.text), ["override"]);
  },
});

// Finding 8: Codex reads at most project_doc_max_bytes (32 KiB by default)
// of its AGENTS.md files; here up to 256 KiB is read, so a line past the cap
// is dropped though Codex never sees it.
Deno.test({
  name: "review F8: a line past Codex's AGENTS.md size cap causes no drop",
  fn() {
    const repo = temp("helm-review-repo-");
    Deno.mkdirSync(join(repo, ".git"));
    const filler = "Filler sentence about nothing in particular.\n".repeat(
      1000,
    );
    Deno.writeTextFileSync(
      join(repo, "AGENTS.md"),
      filler + "Number the options you give to the user.\n",
    );
    const files = prepare(
      handWrittenFiles({ cwd: repo, provider: "codex" }, []),
    );
    assertEquals(
      alreadySaid("Number the options you give to the user.", files),
      null,
    );
  },
});

async function rig() {
  const claude = new FakeDriver("claude");
  const codex = new FakeDriver("codex");
  const store = new Store(":memory:");
  const dataDir = temp("helm-review-data-");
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
  const told = (id: string) =>
    host.eventsAfter(id, 0).filter((event) =>
      event.kind === "helm.instructions"
    ).map((event) => event.native as unknown as ToldEvent);
  return { host, claude, codex, run, told };
}

// Finding 9: one failed note to a running Claude session is recorded as
// `kept` with the new revision pending, and `#tellChange` then returns early
// on `before.pending === now.revision`, so the note is never tried again
// while that process runs: the session works on with the old instructions
// though its provider takes quiet notes.
Deno.test({
  name: "review F9: a running Claude session is told again after a failed note",
  async fn() {
    const cwd = temp("helm-review-cwd-");
    const { host, claude, run, told } = await rig();
    await run({
      kind: "claim-add",
      text: "Lead a PR with why.",
      reach: "inward",
    });
    const receipt = await run({
      kind: "start",
      trustDirectory: true,
      cwd,
      prompt: "hello",
      provider: "claude",
    });
    const id = receipt.sessionId!;
    claude.emit(id, claudeEvents.init());
    claude.emit(id, claudeEvents.result("done"));
    await run({
      kind: "claim-add",
      text: "Number the options you give.",
      reach: "inward",
    });
    // The note fails once (a transient failure); the prompt itself goes in.
    claude.failNext = "transient";
    await run({ kind: "prompt", sessionId: id, text: "go on" });
    assertEquals(told(id).at(-1)!.how, "kept");
    claude.emit(id, claudeEvents.result("done"));
    const before = claude.calls.length;
    await run({ kind: "prompt", sessionId: id, text: "and again" });
    const after = claude.calls.slice(before).filter((call) =>
      call.method === "prompt" && call.input.quiet === true
    );
    assert(after.length === 1, "no second try at the note");
    assertEquals(told(id).at(-1)!.how, "note");
    await host.stop();
  },
});

// Finding 10: `#toldAtStart` reads `#toldNow` after the start resolves, not
// the Told the start was given. Any `#context` for the session in between
// (here a second message while a slow start is under way, after a claim was
// added) overwrites it, so the log records a start with instructions the
// process never had, and no note follows because the record now matches.
Deno.test({
  name:
    "review F10: a start records what that start was given, not what holds later",
  async fn() {
    const cwd = temp("helm-review-cwd-");
    const { host, codex, run, told } = await rig();
    await run({
      kind: "claim-add",
      text: "Lead a PR with why.",
      reach: "inward",
    });
    let open!: () => void;
    const held = new Promise<void>((resolve) => open = resolve);
    let first = true;
    codex.gate = () => {
      if (!first) return Promise.resolve();
      first = false;
      return held;
    };
    const starting = run({
      kind: "start",
      trustDirectory: true,
      cwd,
      prompt: "hello",
      provider: "codex",
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    const call = codex.calls.find((call) => call.method === "startSession")!;
    assert(call.method === "startSession");
    const id = call.id;
    await run({
      kind: "claim-add",
      text: "Number the options you give.",
      reach: "inward",
    });
    const second = run({ kind: "prompt", sessionId: id, text: "and also" });
    await new Promise((resolve) => setTimeout(resolve, 10));
    open();
    await starting;
    await second;
    // A message during a slow start starts the session again; each start
    // records what it was given, whichever finishes first.
    const texts: Record<string, string> = {
      "lead-a-pr-with-why": "Lead a PR with why.",
      "number-the-options-you-give": "Number the options you give.",
    };
    const given = codex.calls.flatMap((call) =>
      call.method === "startSession" && call.id === id
        ? [call.input.instructions ?? ""]
        : []
    );
    const starts = told(id).filter((event) => event.how === "start");
    assert(starts.length > 0, JSON.stringify(told(id)));
    // One record per start, each naming exactly what that start was given.
    const ids = (claimIds: string[]) => [...claimIds].sort().join(" ");
    assertEquals(
      starts.map((start) => ids(start.claimIds)).sort(),
      given.map((text) =>
        ids(
          Object.keys(texts).filter((claimId) => text.includes(texts[claimId])),
        )
      ).sort(),
      JSON.stringify(told(id)),
    );
    await host.stop();
  },
});
