// An account the user paused: nothing new goes there unasked. A bus child
// lands on one only where its provider has no active account left, the agent
// named the provider, and the user said yes.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import type { BusReceived, BusVet } from "../src/host/types.ts";
import { rig, settle } from "./bus-rig.ts";

async function pausedRig(profiles?: string[]) {
  const r = await rig({
    sandbox: false,
    providers: ["codex", "antigravity"],
    ...(profiles ? { profiles } : {}),
  });
  const pause = async (profile: string, paused = true) => {
    const receipt = await r.execute({
      kind: "set-profile-paused",
      profile,
      paused,
    });
    assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
  };
  const vetOf = (id: string) =>
    r.host.eventsAfter(id, 0).find((e) => e.kind === "helm.bus.vet")
      ?.native as BusVet | undefined;
  const brief = (id: string) =>
    r.host.eventsAfter(id, 0).find((e) => e.kind === "helm.bus.received")
      ?.native as BusReceived;
  const starts = (provider: "codex" | "antigravity", id: string) =>
    r.other(provider).calls.filter((c) =>
      c.method === "startSession" && c.id === id
    ).length;
  return { ...r, pause, vetOf, brief, starts };
}

Deno.test("pausing an account shows in the description and lasts", async () => {
  const r = await pausedRig(["~/.claude", "~/.claude-primary"]);
  await r.pause("~/.claude-primary");
  const claude = () =>
    r.host.describe().providers.find((p) => p.id === "claude")!;
  assertEquals(claude().pausedProfiles, ["~/.claude-primary"]);
  assert(r.store.pausedProfiles().has("~/.claude-primary"));
  await r.pause("~/.claude-primary", false);
  assertEquals(claude().pausedProfiles, undefined);
  await r.host.stop();
});

Deno.test("only the user pauses an account, and only one helm uses", async () => {
  const r = await pausedRig();
  const agent = await r.host.execute({
    id: "agent-pause",
    issuedBy: "session:someone",
    kind: "set-profile-paused",
    profile: "~/.claude",
    paused: true,
  });
  assertEquals(agent.status, "failed");
  const unknown = await r.execute({
    kind: "set-profile-paused",
    profile: "~/.nowhere",
    paused: true,
  });
  assertEquals(unknown.status, "failed");
  assertEquals(r.store.pausedProfiles().size, 0);
  await r.host.stop();
});

Deno.test("a paused account is passed over: the default and a child go to an active one", async () => {
  const r = await pausedRig(["~/.claude-primary", "~/.claude"]);
  await r.pause("~/.claude-primary");
  const claude = r.host.describe().providers.find((p) => p.id === "claude")!;
  assertEquals(claude.defaultProfile, "~/.claude");
  const parent = await r.start();
  assertEquals(
    r.host.listSessions().find((s) => s.id === parent)?.profile,
    "~/.claude",
  );
  const child = await r.spawn(parent);
  await settle();
  assertEquals(
    r.host.listSessions().find((s) => s.id === child)?.profile,
    "~/.claude",
  );
  assertEquals(r.vetOf(child), undefined);
  await r.host.stop();
});

Deno.test("a child left on a provider whose accounts are all paused is refused, and told how to ask", async () => {
  const r = await pausedRig();
  const parent = await r.start();
  await r.pause("~/.claude");
  const outcome = await r.driver.tool(parent, "spawn_session", {
    prompt: "x",
  });
  assertEquals(outcome.isError, true);
  assertStringIncludes(outcome.text, "paused every Claude account");
  assertStringIncludes(outcome.text, 'pass provider "claude"');
  assertStringIncludes(outcome.text, '"codex"');
  assertEquals(
    r.host.listSessions().filter((s) => s.parentId === parent).length,
    0,
  );
  await r.host.stop();
});

Deno.test("a named provider with only paused accounts waits for the user's yes, then starts", async () => {
  const r = await pausedRig();
  const parent = await r.start();
  await r.pause("~/.gemini");
  const outcome = await r.driver.tool(parent, "spawn_session", {
    prompt: "critique it",
    provider: "gemini",
  });
  assertEquals(outcome.isError, false, outcome.text);
  assertStringIncludes(outcome.text, "account the user has paused");
  const child = r.host.listSessions().find((s) => s.parentId === parent)!;
  await settle();
  // Nothing started there yet; the user is asked.
  assertEquals(r.starts("antigravity", child.id), 0);
  assertEquals(r.vetOf(child.id)?.paused, "~/.gemini");
  assertEquals(
    r.host.listSessions().find((s) => s.id === child.id)?.busVets,
    1,
  );
  const answer = await r.execute({
    kind: "vet-bus-message",
    sessionId: child.id,
    messageId: r.brief(child.id).messageId,
    allow: true,
  });
  assertEquals(answer.status, "succeeded", JSON.stringify(answer));
  await settle();
  assertEquals(r.starts("antigravity", child.id), 1);
  await r.host.stop();
});

Deno.test("declining a child on a paused account archives it and tells the parent", async () => {
  const r = await pausedRig();
  const parent = await r.start();
  await r.pause("~/.codex");
  await r.spawn(parent, { provider: "codex" });
  const child = r.host.listSessions().find((s) => s.parentId === parent)!;
  await settle();
  const answer = await r.execute({
    kind: "vet-bus-message",
    sessionId: child.id,
    messageId: r.brief(child.id).messageId,
    allow: false,
  });
  assertEquals(answer.status, "succeeded", JSON.stringify(answer));
  await settle();
  assertEquals(
    r.host.listSessions().find((s) => s.id === child.id)?.archived,
    true,
  );
  assertEquals(r.starts("codex", child.id), 0);
  const told = r.driver.calls.filter((c) =>
    c.id === parent && JSON.stringify(c).includes("said no")
  );
  assert(told.length > 0, "the parent is told the user said no");
  await r.host.stop();
});

Deno.test("a child of another provider needs no yes, in a repository it never ran in", async () => {
  const r = await pausedRig();
  const parent = await r.start();
  const child = await r.spawn(parent, { provider: "gemini" });
  await settle();
  assertEquals(r.vetOf(child), undefined);
  assertEquals(r.starts("antigravity", child), 1);
  await r.host.stop();
});
