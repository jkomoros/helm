import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { AgentHost } from "../src/host/host.ts";
import { Store } from "../src/host/store.ts";
import type {
  HostNotification,
  SessionRecord,
  SessionTemplate,
  TemplateFields,
} from "../src/host/types.ts";
import {
  formTemplate,
  matchModel,
  sessionTemplate,
  templateDrafts,
} from "../src/client/templates.ts";
import type { DraftValue } from "../src/client/drafts.ts";
import { parseClientMessage } from "../src/web/protocol.ts";
import { claudeEvents, FakeDriver } from "./fake-driver.ts";

const cwd = Deno.makeTempDirSync({ prefix: "helm-templates-" });
globalThis.addEventListener("unload", () => Deno.removeSync(cwd));

async function rig(store = new Store(":memory:")) {
  const driver = new FakeDriver();
  let next = 0;
  const host = new AgentHost({
    store,
    drivers: [driver],
    config: {
      profiles: ["~/.claude", "~/.claude-second"],
      defaultProfile: "~/.claude",
      defaultMode: "auto",
      defaultSandbox: true,
      idleReleaseMinutes: 0,
    },
    newId: () => `id-${++next}`,
    resolveRepo: (dir) => ({ repoRoot: dir, externalGitDir: null }),
  });
  await host.start();
  const notifications: HostNotification[] = [];
  host.subscribe((notification) => notifications.push(notification));
  return { host, driver, store, notifications };
}

const fields: TemplateFields = {
  name: "Reviewer",
  description: "Reviews the branch",
  cwd: "~/Code/app",
  provider: "claude",
  profile: "~/.claude-second",
  model: null,
  mode: "auto",
  sandbox: true,
  worktree: false,
  instructions: "You review code.",
  prompt: "",
};

Deno.test("a template is saved, changed and deleted, and the page is told", async () => {
  const { host, notifications } = await rig();
  const saved = await host.execute({
    id: "c1",
    kind: "save-template",
    issuedBy: "local",
    template: fields,
  });
  assertEquals(saved.status, "succeeded", JSON.stringify(saved));
  const id = saved.result!.templateId as string;
  let [template] = host.describe().templates;
  assertEquals(template.id, id);
  assertEquals(template.profile, "~/.claude-second");
  assertEquals(template.sandbox, true);
  assertEquals(template.worktree, false);
  assertEquals(template.model, null);
  assertEquals(template.updatedBy, "local");
  assert(notifications.some((each) => each.type === "templates"));

  await host.execute({
    id: "c2",
    kind: "save-template",
    issuedBy: "local",
    templateId: id,
    template: { ...fields, name: "Careful reviewer", sandbox: null },
  });
  [template] = host.describe().templates;
  assertEquals(host.describe().templates.length, 1);
  assertEquals(template.name, "Careful reviewer");
  assertEquals(template.sandbox, null);

  const gone = await host.execute({
    id: "c3",
    kind: "delete-template",
    issuedBy: "local",
    templateId: id,
  });
  assertEquals(gone.status, "succeeded");
  assertEquals(host.describe().templates, []);
});

Deno.test("a template with a choice helm does not offer is refused", async () => {
  const { host } = await rig();
  for (
    const [n, bad] of [
      { ...fields, profile: "~/.nowhere" },
      { ...fields, mode: "yolo" },
      { ...fields, name: "  " },
    ].entries()
  ) {
    const receipt = await host.execute({
      id: `bad-${n}`,
      kind: "save-template",
      issuedBy: "local",
      template: bad,
    });
    assertEquals(receipt.status, "failed");
    assertEquals(receipt.error?.code, "bad-template");
  }
  assertEquals(host.describe().templates, []);
});

Deno.test("a session's own instructions reach its agent at start and resume", async () => {
  const store = new Store(":memory:");
  const { host, driver } = await rig(store);
  const receipt = await host.execute({
    id: "s1",
    kind: "start",
    issuedBy: "local",
    trustDirectory: true,
    cwd,
    prompt: "look at it",
    instructions: "You only read.",
  });
  assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
  const call = driver.calls[0];
  assert(call.method === "startSession");
  assertStringIncludes(call.input.instructions ?? "", "You only read.");
  // Not a template maker: no tools to save templates.
  assertEquals(
    (call.input.tools ?? []).some((tool) => tool.name === "save_template"),
    false,
  );
  const id = receipt.sessionId!;
  const session = store.session(id)!;
  assertEquals(session.instructions, "You only read.");
  assertEquals(session.makesTemplates, false);
  driver.emit(id, claudeEvents.init());
  driver.emit(id, claudeEvents.result());
  driver.close(id);
  await host.execute({
    id: "p1",
    kind: "prompt",
    issuedBy: "local",
    sessionId: id,
    text: "more",
  });
  const resumed = driver.calls.at(-1)!;
  assert(resumed.method === "prompt");
  assertStringIncludes(
    resumed.options.resume.instructions ?? "",
    "You only read.",
  );
  await host.stop();
});

Deno.test("a session started to make templates saves one with its tools", async () => {
  const { host, driver } = await rig();
  const receipt = await host.execute({
    id: "s1",
    kind: "start",
    issuedBy: "local",
    trustDirectory: true,
    cwd,
    prompt: "a reviewer, please",
    provider: "claude",
    makesTemplates: true,
  });
  assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
  const id = receipt.sessionId!;
  const call = driver.calls[0];
  assert(call.method === "startSession");
  assertStringIncludes(call.input.instructions ?? "", "session template");

  const options = JSON.parse((await driver.tool(id, "template_options")).text);
  assertEquals(options.providers[0].id, "claude");
  assertEquals(options.providers[0].profiles, [
    "~/.claude",
    "~/.claude-second",
  ]);
  assertEquals(options.templates, []);

  const refused = await driver.tool(id, "save_template", {
    name: "Reviewer",
    mode: "nonsense",
  });
  assert(refused.isError);
  assertStringIncludes(refused.text, "Not saved");

  const saved = await driver.tool(id, "save_template", {
    name: "Reviewer",
    instructions: "You review code.",
    sandbox: false,
  });
  assertEquals(saved.isError, false, saved.text);
  const [template] = host.describe().templates;
  assertEquals(template.name, "Reviewer");
  assertEquals(template.sandbox, false);
  assertEquals(template.provider, null);
  assertEquals(template.updatedBy, `session:${id}`);

  const changed = await driver.tool(id, "save_template", {
    id: template.id,
    name: "Reviewer",
    instructions: "You review code, briefly.",
  });
  assertEquals(changed.isError, false, changed.text);
  assertEquals(host.describe().templates.length, 1);
  assertEquals(
    host.describe().templates[0].instructions,
    "You review code, briefly.",
  );
});

Deno.test("the page's save-template command is parsed", () => {
  const message = parseClientMessage(
    JSON.stringify({
      type: "command",
      command: {
        id: "c1",
        kind: "save-template",
        template: { ...fields, extra: "dropped" },
      },
    }),
    "local",
  );
  assert(message.type === "command");
  assert(message.command.kind === "save-template");
  assertEquals(message.command.template, fields);
});

function template(changes: Partial<SessionTemplate>): SessionTemplate {
  return {
    ...fields,
    id: "t1",
    createdAt: "",
    updatedAt: "",
    updatedBy: "local",
    ...changes,
  };
}

Deno.test("picking a template sets what it sets and keeps the rest", () => {
  const changes = templateDrafts(
    template({ cwd: null, model: "opus", prompt: "Review:" }),
    "claude",
    "~/.claude-second",
    "the login page",
    null,
  );
  const set = new Map(changes.set);
  assertEquals(set.get("new:template"), "t1");
  assertEquals(set.has("new:cwd"), false);
  assertEquals(set.get("new:profile:claude"), "~/.claude-second");
  assertEquals(set.get("new:model:~/.claude-second"), "opus");
  assertEquals(set.get("new:mode:claude"), "auto");
  assertEquals(set.get("new:worktree"), false);
  assertEquals(changes.clear, ["new:worktree:"]);
  assertEquals(set.get("new:instructions"), "You review code.");
  assertEquals(set.get("new:prompt"), "Review:\n\nthe login page");
});

Deno.test("picking another template, or none, takes the last one's prompt out", () => {
  const before = template({ prompt: "Review:" });
  const none = new Map(
    templateDrafts(null, "claude", "~/.claude", "Review:\n\nit", before).set,
  );
  assertEquals(none.get("new:prompt"), "it");
  assertEquals(none.get("new:instructions"), "");
  const next = new Map(
    templateDrafts(
      template({ id: "t2", prompt: "Fix:" }),
      "claude",
      "~/.claude",
      "Review:\n\nit",
      before,
    ).set,
  );
  assertEquals(next.get("new:prompt"), "Fix:\n\nit");
});

/** Drafts as a map, with what picking a template (or none) does to them. */
function pick(
  drafts: Map<string, DraftValue>,
  picked: SessionTemplate | null,
  previous: SessionTemplate | null,
): void {
  const changes = templateDrafts(
    picked,
    "claude",
    "~/.claude",
    "",
    previous,
    (key) => drafts.get(key),
  );
  for (const prefix of changes.clear) {
    for (const key of [...drafts.keys()]) {
      if (key.startsWith(prefix)) drafts.delete(key);
    }
  }
  for (const key of changes.forget) drafts.delete(key);
  for (const [key, value] of changes.set) drafts.set(key, value);
}

const restorable = [
  "new:cwd",
  "new:provider",
  "new:profile:claude",
  "new:model:~/.claude",
  "new:mode:claude",
  "new:sandbox",
];

function shown(drafts: Map<string, DraftValue>) {
  return Object.fromEntries(restorable.map((key) => [key, drafts.get(key)]));
}

Deno.test("clearing a template puts back what it set", () => {
  const drafts = new Map<string, DraftValue>([
    ["new:mode:claude", "default"],
    ["new:sandbox", true],
  ]);
  const before = shown(drafts);
  const bugFix = template({
    cwd: "~/Code/app",
    provider: "claude",
    profile: "~/.claude",
    model: "small",
    mode: "plan",
    sandbox: false,
  });
  pick(drafts, bugFix, null);
  assertEquals(drafts.get("new:model:~/.claude"), "small");
  assertEquals(drafts.get("new:mode:claude"), "plan");
  pick(drafts, null, bugFix);
  assertEquals(shown(drafts), before);
  assertEquals(drafts.has("new:template"), false);
  assertEquals(drafts.has("new:template-undo"), false);
});

Deno.test("clearing a template keeps a field changed since it was picked", () => {
  const drafts = new Map<string, DraftValue>([["new:mode:claude", "default"]]);
  const bugFix = template({ model: "small", mode: "plan" });
  pick(drafts, bugFix, null);
  drafts.set("new:model:~/.claude", "large");
  pick(drafts, null, bugFix);
  assertEquals(drafts.get("new:model:~/.claude"), "large");
  assertEquals(drafts.get("new:mode:claude"), "default");
});

Deno.test("picking A, then B, then none puts back what was there before A", () => {
  const drafts = new Map<string, DraftValue>([
    ["new:model:~/.claude", "medium"],
    ["new:sandbox", true],
  ]);
  const before = shown(drafts);
  const a = template({ id: "a", model: "small", mode: "plan", sandbox: null });
  const b = template({ id: "b", model: "large", mode: null, sandbox: false });
  pick(drafts, a, null);
  pick(drafts, b, a);
  // B's own, and A's mode is undone: B leaves the mode alone.
  assertEquals(drafts.get("new:model:~/.claude"), "large");
  assertEquals(drafts.has("new:mode:claude"), false);
  assertEquals(drafts.get("new:sandbox"), false);
  pick(drafts, null, b);
  assertEquals(shown(drafts), before);
});

Deno.test("the form saved as a template keeps what it does not show", () => {
  const form: Record<string, string> = {
    cwd: " ~/Code/app ",
    provider: "codex",
    profile: "~/.codex",
    model: "",
    mode: "auto",
    instructions: " Be brief. ",
    prompt: "not kept",
  };
  const saved = formTemplate(
    (field) => form[field] ?? null,
    " Brief ",
    { sandbox: false, worktree: false },
    template({ sandbox: true, worktree: true, prompt: "Go:" }),
  );
  assertEquals(saved, {
    name: "Brief",
    description: "Reviews the branch",
    cwd: "~/Code/app",
    provider: "codex",
    profile: "~/.codex",
    model: null,
    mode: "auto",
    sandbox: true,
    worktree: true,
    instructions: "Be brief.",
    prompt: "Go:",
  });
});

function record(changes: Partial<SessionRecord>): SessionRecord {
  return {
    id: "s1",
    provider: "claude",
    title: "Review the login change",
    cwd: "/code/app",
    repoRoot: "/code/app",
    groupRoot: null,
    profile: "~/.claude-second",
    mode: "plan",
    model: "claude-opus-5-5",
    sandbox: true,
    instructions: "You review code.",
    makesTemplates: false,
    ...changes,
  } as SessionRecord;
}

const models = [{
  id: "opus",
  resolved: "claude-opus-5-5",
  label: "Opus",
  description: "",
  secondary: false,
  default: true,
}];

Deno.test("a session saved as a template keeps where and how it worked", () => {
  assertEquals(sessionTemplate(record({}), " Reviewer ", models), {
    name: "Reviewer",
    description: "From the session “Review the login change”",
    cwd: "/code/app",
    provider: "claude",
    profile: "~/.claude-second",
    // Named as the form offers it, not by the full id reported.
    model: "opus",
    mode: "plan",
    sandbox: true,
    worktree: false,
    instructions: "You review code.",
    prompt: "",
  });
});

Deno.test("a session in a worktree is saved as its repository, in a new worktree", () => {
  const saved = sessionTemplate(
    record({
      cwd: "/code/worktrees/app/fix-login",
      model: null,
      instructions: null,
    }),
    "Fix",
    models,
  );
  assertEquals(saved.cwd, "/code/app");
  assertEquals(saved.worktree, true);
  assertEquals(saved.model, null);
  assertEquals(saved.instructions, "");
});

Deno.test("a model the profile does not list is kept as the session had it", () => {
  assertEquals(
    sessionTemplate(record({ model: "something-new" }), "X", models).model,
    "something-new",
  );
});

Deno.test("a model named loosely is matched to one the form offers", () => {
  const offered = [
    {
      id: "claude-opus-5-5",
      resolved: "claude-opus-5-5",
      label: "Opus 5.5",
      description: "",
      secondary: false,
      default: true,
    },
    {
      id: "claude-opus-4-1",
      resolved: "claude-opus-4-1",
      label: "Opus 4.1",
      description: "",
      secondary: true,
      default: false,
    },
    {
      id: "sonnet",
      resolved: "claude-sonnet-5-5",
      label: "Sonnet 5.5",
      description: "",
      secondary: false,
      default: false,
    },
  ];
  assertEquals(matchModel("sonnet", offered), "sonnet");
  assertEquals(matchModel("claude-sonnet-5-5", offered), "sonnet");
  assertEquals(matchModel("Opus 4.1", offered), "claude-opus-4-1");
  // Loosely: the default among those it names.
  assertEquals(matchModel("opus", offered), "claude-opus-5-5");
  assertEquals(matchModel("Haiku", offered), null);
  assertEquals(matchModel(" ", offered), null);
});

Deno.test("a session remembers the template it was started from, while it exists", async () => {
  const store = new Store(":memory:");
  const { host } = await rig(store);
  const saved = await host.execute({
    id: "t",
    kind: "save-template",
    issuedBy: "local",
    template: fields,
  });
  const templateId = saved.result!.templateId as string;
  const start = async (id: string, from?: string) => {
    const receipt = await host.execute({
      id,
      kind: "start",
      issuedBy: "local",
      trustDirectory: true,
      cwd,
      prompt: "go",
      ...(from ? { templateId: from } : {}),
    });
    assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
    return store.session(receipt.sessionId!)!;
  };
  assertEquals((await start("s1", templateId)).templateId, templateId);
  assertEquals((await start("s2")).templateId, null);
  assertEquals((await start("s3", "gone")).templateId, null);
  await host.stop();
});
