import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import {
  excerptMessages,
  FOLLOW_UP_EXCERPT,
  MESSAGES_PER_SESSION,
  parseSuggestions,
  PROMPT_EXCERPT,
  SESSION_BUDGET,
  SUGGEST_AFTER_SESSIONS,
  SUGGEST_INTERVAL_MS,
  suggestDue,
  TOTAL_BUDGET,
  withinBudget,
} from "../src/host/template-suggest.ts";
import type { TemplateChoices } from "../src/host/template-tools.ts";
import type { HostNotification } from "../src/host/types.ts";
import { claudeEvents, FakeDriver } from "./fake-driver.ts";

const cwd = Deno.makeTempDirSync({ prefix: "helm-suggest-" });
globalThis.addEventListener(
  "unload",
  () => Deno.removeSync(cwd, { recursive: true }),
);

const choices: TemplateChoices = {
  providers: [{
    id: "claude",
    label: "Claude",
    profiles: ["~/.claude"],
    defaultProfile: "~/.claude",
    modes: [{ id: "auto", label: "Auto", description: "" }],
    defaultMode: "auto",
    sandbox: true,
  }],
  models: {},
  recentDirectories: [],
};

Deno.test("suggestions are read out of an answer, and bad ones left out", () => {
  const answer = `Here you go:
{"suggestions": [
  {"name": "Reviewer", "reason": "5 review sessions", "mode": "auto",
   "instructions": "You review code."},
  {"name": "Bad", "mode": "yolo"},
  {"description": "no name"}
]}`;
  const proposals = parseSuggestions(answer, choices);
  assertEquals(proposals.length, 1);
  assertEquals(proposals[0].template.name, "Reviewer");
  assertEquals(proposals[0].template.mode, "auto");
  assertEquals(proposals[0].template.cwd, null);
  assertEquals(proposals[0].reason, "5 review sessions");
  assertEquals(parseSuggestions("Nothing repeats.", choices), []);
  assertEquals(parseSuggestions("{not json}", choices), []);
  assertEquals(parseSuggestions('{"suggestions": []}', choices), []);
});

Deno.test("a look comes due after enough new sessions and long enough", () => {
  const now = new Date("2026-12-16T12:00:00Z");
  assertEquals(suggestDue(SUGGEST_AFTER_SESSIONS - 1, null, now), false);
  assertEquals(suggestDue(SUGGEST_AFTER_SESSIONS, null, now), true);
  const recent = new Date(now.getTime() - 1000).toISOString();
  assertEquals(suggestDue(SUGGEST_AFTER_SESSIONS, recent, now), false);
  const old = new Date(now.getTime() - SUGGEST_INTERVAL_MS).toISOString();
  assertEquals(suggestDue(SUGGEST_AFTER_SESSIONS, old, now), true);
});

Deno.test("a session's messages are shown in order, cut short, within its budget", () => {
  const long = (char: string) => char.repeat(1000);
  const shown = excerptMessages([long("a"), "  ", long("b"), "short"]);
  assertEquals(shown.length, 3);
  assertEquals(shown[0].length, PROMPT_EXCERPT);
  assert(shown[0].endsWith("…"));
  assertEquals(shown[1].length, FOLLOW_UP_EXCERPT);
  assert(shown[1].startsWith("b"));
  assertEquals(shown[2], "short");

  const many = excerptMessages(
    Array.from({ length: 30 }, (_, n) => `${n} ${long("x")}`),
  );
  assert(many.length <= MESSAGES_PER_SESSION);
  assert(
    many.reduce((sum, each) => sum + each.length, 0) <= SESSION_BUDGET,
  );
  assertEquals(
    many.map((each) => each.split(" ")[0]),
    [
      ...many.keys(),
    ].map(String),
  );
});

Deno.test("older sessions are left out past the total budget, the newest kept", () => {
  const session = (size: number) => ({ messages: ["x".repeat(size)] });
  const all = Array.from({ length: 40 }, () => session(SESSION_BUDGET));
  const kept = withinBudget(all);
  assert(kept.length < all.length);
  assertEquals(kept.length, Math.floor(TOTAL_BUDGET / SESSION_BUDGET));
  assertEquals(withinBudget([session(TOTAL_BUDGET * 2)]).length, 1);
});

async function rig(suggestTemplates: boolean) {
  const driver = new FakeDriver();
  let next = 0;
  const store = new Store(":memory:");
  const host = new AgentHost({
    store,
    drivers: [driver],
    config: {
      profiles: ["~/.claude"],
      defaultProfile: "~/.claude",
      defaultMode: "auto",
      defaultSandbox: false,
      idleReleaseMinutes: 0,
      nameSessions: false,
      dataDir: cwd,
      suggestTemplates,
    },
    newId: () => `id-${++next}`,
    resolveRepo: (dir) => ({ repoRoot: dir, externalGitDir: null }),
  });
  await host.start();
  const notifications: HostNotification[] = [];
  host.subscribe((each) => notifications.push(each));
  let commands = 0;
  const start = async (prompt: string) => {
    const receipt = await host.execute({
      id: `start-${++commands}`,
      kind: "start",
      issuedBy: "local",
      trustDirectory: true,
      cwd,
      prompt,
    });
    assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
    return receipt.sessionId!;
  };
  return { host, driver, store, notifications, start };
}

/** The session helm made for its look, from the calls the driver saw. */
function lookCall(driver: FakeDriver) {
  const call = driver.calls.find((each) =>
    each.method === "startSession" && each.input.bare === true
  );
  assert(call?.method === "startSession");
  return call;
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

Deno.test("after enough sessions an agent looks, and its suggestions wait for the human", async () => {
  const { host, driver, start } = await rig(true);
  for (let n = 1; n < SUGGEST_AFTER_SESSIONS; n++) {
    await start(`review the login change ${n}`);
  }
  assertEquals(host.describe().suggestions.looking, false);
  await start("review the signup change");
  assertEquals(host.describe().suggestions.looking, true);
  const call = lookCall(driver);
  assertEquals(call.input.model, "sonnet");
  // It reads the first prompts, and is given nothing to act with.
  assertStringIncludes(call.input.text ?? "", "review the signup change");
  assertEquals(call.input.tools, undefined);

  const sessionId = call.id;
  driver.emit(
    sessionId,
    claudeEvents.result(JSON.stringify({
      suggestions: [{
        name: "Reviewer",
        reason: "5 review sessions",
        instructions: "You review code.",
      }],
    })),
  );
  await tick();
  const { pending, looking, lastLook } = host.describe().suggestions;
  assertEquals(looking, false);
  assertEquals(lastLook?.error, null);
  assertEquals(pending.length, 1);
  assertEquals(pending[0].template.instructions, "You review code.");
  // Nothing is saved until the human accepts it.
  assertEquals(host.describe().templates, []);

  // Not again at once, though another session starts.
  const before = driver.calls.length;
  await start("one more");
  assertEquals(
    driver.calls.slice(before).filter((each) =>
      each.method === "startSession" && each.input.bare === true
    ).length,
    0,
  );
  await host.stop();
});

Deno.test("a suggestion is accepted as proposed or as edited, or dismissed", async () => {
  const { host, driver } = await rig(false);
  const asked = await host.execute({
    id: "look",
    kind: "suggest-templates",
    issuedBy: "local",
  });
  assertEquals(asked.status, "succeeded");
  const call = lookCall(driver);
  driver.emit(
    call.id,
    claudeEvents.result(JSON.stringify({
      suggestions: [
        { name: "Reviewer", instructions: "You review." },
        { name: "Notes", instructions: "You write notes." },
        { name: "Chores", mode: "auto" },
      ],
    })),
  );
  await tick();
  const [chores, notes, reviewer] = [
    ...host.describe().suggestions.pending,
  ].sort((a, b) => a.template.name.localeCompare(b.template.name));

  const accepted = await host.execute({
    id: "a1",
    kind: "accept-suggestion",
    issuedBy: "local",
    suggestionId: reviewer.id,
  });
  assertEquals(accepted.status, "succeeded", JSON.stringify(accepted));
  const edited = await host.execute({
    id: "a2",
    kind: "accept-suggestion",
    issuedBy: "local",
    suggestionId: notes.id,
    template: { ...notes.template, name: "Release notes" },
  });
  assertEquals(edited.status, "succeeded", JSON.stringify(edited));
  const dismissed = await host.execute({
    id: "d1",
    kind: "dismiss-suggestion",
    issuedBy: "local",
    suggestionId: chores.id,
  });
  assertEquals(dismissed.status, "succeeded");
  assertEquals(
    host.describe().templates.map((each) => each.name),
    ["Release notes", "Reviewer"],
  );
  assertEquals(host.describe().suggestions.pending, []);
  // Settled once: accepting it again is refused.
  const again = await host.execute({
    id: "a3",
    kind: "accept-suggestion",
    issuedBy: "local",
    suggestionId: reviewer.id,
  });
  assertEquals(again.error?.code, "no-suggestion");
  await host.stop();
});

Deno.test("with suggestions off, helm does not look of itself", async () => {
  const { host, driver, start } = await rig(false);
  for (let n = 0; n < SUGGEST_AFTER_SESSIONS + 1; n++) await start(`task ${n}`);
  assertEquals(
    driver.calls.some((each) =>
      each.method === "startSession" && each.input.bare === true
    ),
    false,
  );
  await host.stop();
});

Deno.test("a look that fails says so, and the next can run", async () => {
  const { host, driver } = await rig(false);
  await host.execute({
    id: "l1",
    kind: "suggest-templates",
    issuedBy: "local",
  });
  const call = lookCall(driver);
  driver.emit(
    call.id,
    { ...claudeEvents.result("x"), subtype: "error_during_execution" },
  );
  await tick();
  const { looking, lastLook } = host.describe().suggestions;
  assertEquals(looking, false);
  assert(lastLook?.error);
  await host.stop();
});

Deno.test("a look is told which template each session was started from", async () => {
  const { host, driver } = await rig(false);
  const saved = await host.execute({
    id: "t",
    kind: "save-template",
    issuedBy: "local",
    template: {
      name: "Reviewer",
      description: "",
      cwd: null,
      provider: null,
      profile: null,
      model: null,
      mode: null,
      sandbox: null,
      worktree: null,
      instructions: "You review.",
      prompt: "",
    },
  });
  await host.execute({
    id: "s",
    kind: "start",
    issuedBy: "local",
    trustDirectory: true,
    cwd,
    prompt: "review it",
    templateId: saved.result!.templateId as string,
  });
  await host.execute({ id: "l", kind: "suggest-templates", issuedBy: "local" });
  assertStringIncludes(
    lookCall(driver).input.text ?? "",
    '"template":"Reviewer"',
  );
  await host.stop();
});

Deno.test("a look is shown the human's own follow-ups, not helm's or an agent's", async () => {
  const { host, driver, store, start } = await rig(false);
  const id = await start("fix the flaky login test");
  driver.emit(id, claudeEvents.result("Fixed."));
  await tick();
  const say = async (text: string) => {
    const receipt = await host.execute({
      id: `say-${text}`,
      kind: "prompt",
      issuedBy: "local",
      sessionId: id,
      text,
    });
    assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
    driver.emit(id, claudeEvents.result("Done."));
    await tick();
  };
  await say("run deno task test before you commit");
  store.appendEvent(id, {
    source: "helm",
    kind: "helm.prompt",
    role: "user",
    text: "[helm bus] a note from another session",
    toolName: null,
    toolUseId: null,
    parentToolUseId: null,
    native: {
      text: "[helm bus] a note from another session",
      issuedBy: "session:other",
      origin: { kind: "system", reason: "bus" },
    },
  });
  await say("open it as a draft pull request");

  const asked = await host.execute({
    id: "look",
    kind: "suggest-templates",
    issuedBy: "local",
  });
  assertEquals(asked.status, "succeeded");
  const text = lookCall(driver).input.text ?? "";
  const listed = JSON.parse(text.slice(text.lastIndexOf("\n\n") + 2));
  assertEquals(listed[0].messages, [
    "fix the flaky login test",
    "run deno task test before you commit",
    "open it as a draft pull request",
  ]);
  assertEquals(listed[0].prompt, undefined);
  assert(!text.includes("a note from another session"));
  await host.stop();
});
