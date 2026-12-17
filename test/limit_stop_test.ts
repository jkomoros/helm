// A turn cut off by the provider's usage limit: helm pauses the session,
// resumes it once the limit lifts, and sends no new work into the limit.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { Store } from "../src/host/store.ts";
import type { InputOrigin, ProfileLimit } from "../src/host/types.ts";
import {
  LIMIT_STOP_WINDOW,
  parseLimitStop,
  RESUME_MARGIN_MS,
  resumeAt,
  turnErrorText,
} from "../src/host/limit-stop.ts";
import {
  blockedUntil,
  chooseProfile,
  providerBlockedUntil,
} from "../src/client/usage.ts";
import { waitLine } from "../src/client/attention.ts";
import { acpEvents, claudeEvents, codexEvents } from "./fake-driver.ts";
import { cwd, rig, settle } from "./bus-rig.ts";

type Rig = Awaited<ReturnType<typeof rig>>;

const NOW = Date.parse("2026-01-01T00:00:00Z");
const HOUR = 3_600_000;

const record = (r: Rig, id: string) =>
  r.host.listSessions().find((s) => s.id === id)!;

const given = (r: Rig, id: string) =>
  r.driver.calls.flatMap((call) =>
    call.method === "prompt" && call.id === id
      ? [{ text: call.input.text, origin: call.input.origin as InputOrigin }]
      : []
  );

// Recognising it

Deno.test("each provider's limit error is recognised, with its reset", () => {
  const gemini = parseLimitStop(
    "Individual quota reached. Please upgrade your subscription to " +
      "increase your limits. Resets in 2h20m13s.",
    NOW,
  );
  assertEquals(gemini?.resetsAt, NOW + 2 * HOUR + 20 * 60_000 + 13_000);
  const codex = parseLimitStop(
    "You've hit your usage limit. Upgrade to Pro, or try again in 3 days " +
      "1 hour 49 minutes. (usageLimitExceeded)",
    NOW,
  );
  assertEquals(codex?.resetsAt, NOW + 73 * HOUR + 49 * 60_000);
  const epoch = parseLimitStop("Claude AI usage limit reached|1767232800", NOW);
  assertEquals(epoch?.resetsAt, 1767232800 * 1000);
  // A clock time in a named zone: 3pm in London is 15:00 UTC in January.
  const clock = parseLimitStop(
    "rate_limit: You've hit your limit · resets 3pm (Europe/London)",
    NOW,
  );
  assertEquals(clock?.resetsAt, Date.parse("2026-01-01T15:00:00Z"));
  const unsaid = parseLimitStop("5-hour limit reached", NOW);
  assertEquals(unsaid?.resetsAt, null);
});

Deno.test("other errors are not limit stops", () => {
  assertEquals(parseLimitStop("Context limit reached · /compact", NOW), null);
  assertEquals(parseLimitStop("prompt is too long", NOW), null);
  assertEquals(parseLimitStop("The agent exited.", NOW), null);
});

Deno.test("the error is read from each provider's turn end, not its success", () => {
  assertEquals(turnErrorText("result", claudeEvents.result("done")), null);
  assertEquals(
    turnErrorText("result", {
      type: "result",
      subtype: "success",
      is_error: true,
      result: "Claude AI usage limit reached|1767232800",
    }),
    "Claude AI usage limit reached|1767232800",
  );
  assertEquals(
    turnErrorText("result", acpEvents.failed("Individual quota reached.")),
    "Individual quota reached.",
  );
  assertStringIncludes(
    turnErrorText(
      "result",
      codexEvents.turnCompleted("t", "failed", "You've hit your usage limit."),
    ) ?? "",
    "usage limit",
  );
  assertEquals(
    turnErrorText("helm.error", { message: "Could not start." }),
    "Could not start.",
  );
});

Deno.test("the resume: at the reset, else the account's, else a doubling backoff", () => {
  const stop = { resetsAt: NOW + HOUR, text: "" };
  assertEquals(resumeAt(stop, [], NOW, null), {
    at: NOW + HOUR + RESUME_MARGIN_MS,
    backoffMs: null,
  });
  const unsaid = { resetsAt: null, text: "" };
  assertEquals(
    resumeAt(unsaid, [{ resetsAt: (NOW + 2 * HOUR) / 1000 }], NOW, null).at,
    NOW + 2 * HOUR + RESUME_MARGIN_MS,
  );
  const first = resumeAt(unsaid, [], NOW, null);
  assertEquals(first.backoffMs, 30 * 60_000);
  assertEquals(resumeAt(unsaid, [], NOW, first.backoffMs).backoffMs, HOUR);
  assertEquals(resumeAt(unsaid, [], NOW, 4 * HOUR).backoffMs, 4 * HOUR);
});

// The account

const limit = (
  profile: string,
  status: string,
  resetsAt: number | null,
  window = "five_hour",
): ProfileLimit => ({
  profile,
  window,
  status,
  utilization: 0.3,
  resetsAt: resetsAt === null ? null : resetsAt / 1000,
  updatedAt: new Date(NOW).toISOString(),
});

Deno.test("a refusing window, or a limit stop, blocks the account until it lifts", () => {
  assertEquals(blockedUntil([limit("a", "allowed", NOW + HOUR)], NOW), null);
  assertEquals(
    blockedUntil([limit("a", "rejected", NOW + HOUR)], NOW),
    NOW + HOUR,
  );
  assertEquals(
    blockedUntil(
      [limit("a", "rejected", NOW + HOUR, LIMIT_STOP_WINDOW)],
      NOW + 2 * HOUR,
    ),
    null,
  );
  // Nothing says when it would lift: not held as blocked.
  assertEquals(blockedUntil([limit("a", "rejected", null)], NOW), null);
});

Deno.test("chooseProfile passes over a blocked account; none when all are", () => {
  const limits = [limit("a", "rejected", NOW + HOUR)];
  assertEquals(
    chooseProfile(["a", "b"], limits, () => false, { preferred: "a", now: NOW })
      ?.profile,
    "b",
  );
  const all = [...limits, limit("b", "rejected", NOW + 3 * HOUR)];
  assertEquals(
    chooseProfile(["a", "b"], all, () => false, { now: NOW }),
    null,
  );
  assertEquals(
    providerBlockedUntil(["a", "b"], all, () => false, undefined, NOW),
    NOW + HOUR,
  );
  assertEquals(
    providerBlockedUntil(["a", "b"], limits, () => false, undefined, NOW),
    null,
  );
});

// The host

/** Ends a Claude session's turn on the usage limit. */
function limitStop(r: Rig, id: string, text: string) {
  r.driver.emit(id, {
    type: "result",
    subtype: "success",
    is_error: true,
    result: text,
  });
}

Deno.test("a turn the limit cut off is paused, and resumed at the reset with the carry-on prompt", async () => {
  const r = await rig();
  const id = await r.start();
  limitStop(r, id, "You've hit your usage limit. Resets in 2h.");
  await settle();
  const paused = record(r, id);
  assertEquals(paused.status, "idle");
  assertEquals(
    paused.wait?.limit?.resumesAt,
    new Date(NOW + 2 * HOUR + RESUME_MARGIN_MS).toISOString(),
  );
  assertStringIncludes(waitLine(paused.wait!, NOW), "Paused by usage limit");
  // The account is blocked until then.
  const blocked = r.host.limits().find((l) => l.window === LIMIT_STOP_WINDOW);
  assertEquals(blocked?.status, "rejected");
  assertEquals(blocked?.resetsAt, (NOW + 2 * HOUR) / 1000);

  r.clock.now += 2 * HOUR;
  await r.host.waitWatch.tick();
  await settle();
  assertEquals(given(r, id).length, 0);
  r.clock.now += RESUME_MARGIN_MS;
  await r.host.waitWatch.tick();
  await settle();
  const woke = given(r, id);
  assertEquals(woke.length, 1);
  assertStringIncludes(woke[0].text, "cut off by Claude's usage limit");
  assertStringIncludes(woke[0].text, "Carry on where you stopped.");
  // It stays on its account.
  assertEquals(record(r, id).profile, "~/.claude");
  // A turn that then runs to its end unblocks the account.
  r.finish(id, "carried on");
  await settle();
  assertEquals(
    r.host.limits().find((l) => l.window === LIMIT_STOP_WINDOW)?.status,
    "allowed",
  );
  await r.host.stop();
});

Deno.test("the pause survives a restart", async () => {
  const store = new Store(":memory:", () => new Date(NOW));
  const first = await rig({ store });
  const id = await first.start();
  limitStop(first, id, "Claude AI usage limit reached|" + (NOW + HOUR) / 1000);
  await settle();
  assert(record(first, id).wait?.limit);
  await first.host.stop();
  const second = await rig({ store });
  assert(record(second, id).wait?.limit);
  second.clock.now = NOW + HOUR + RESUME_MARGIN_MS;
  await second.host.waitWatch.tick();
  await settle();
  assertEquals(given(second, id).length, 1);
  await second.host.stop();
});

Deno.test("a message from the user resumes it early; Don't resume cancels", async () => {
  const r = await rig();
  const id = await r.start();
  limitStop(r, id, "You've hit your usage limit. Resets in 2h.");
  await settle();
  const told = await r.execute({ kind: "prompt", sessionId: id, text: "go" });
  assertEquals(told.status, "succeeded", JSON.stringify(told));
  await settle();
  assertEquals(record(r, id).wait, undefined);

  const other = await r.start("another");
  limitStop(r, other, "You've hit your usage limit. Resets in 2h.");
  await settle();
  assert(record(r, other).wait?.limit);
  await r.execute({ kind: "wait", sessionId: other, action: "stop" });
  assertEquals(record(r, other).wait, undefined);
  r.clock.now += 3 * HOUR;
  await r.host.waitWatch.tick();
  await settle();
  assertEquals(given(r, other).length, 0);
  await r.host.stop();
});

Deno.test("Resume now resumes it, saying the limit may not have lifted", async () => {
  const r = await rig();
  const id = await r.start();
  limitStop(r, id, "You've hit your usage limit. Resets in 2h.");
  await settle();
  await r.execute({ kind: "wait", sessionId: id, action: "wake" });
  await settle();
  const woke = given(r, id);
  assertEquals(woke.length, 1);
  assertStringIncludes(woke[0].text, "Resumed by the user");
  await r.host.stop();
});

Deno.test("Gemini's and Codex's limit errors pause their sessions too", async () => {
  const r = await rig({ sandbox: false, providers: ["codex", "antigravity"] });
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
  const gemini = await start("antigravity");
  r.other("antigravity").emit(
    gemini,
    acpEvents.failed(
      "Individual quota reached. Please upgrade your subscription to " +
        "increase your limits. Resets in 2h20m13s.",
    ),
  );
  const codex = await start("codex");
  r.other("codex").emit(codex, codexEvents.turnStarted(`thread-${codex}`));
  r.other("codex").emit(
    codex,
    codexEvents.turnCompleted(
      `thread-${codex}`,
      "failed",
      "You've hit your usage limit. Try again in 45 minutes.",
    ),
  );
  await settle();
  assertEquals(
    record(r, gemini).wait?.limit?.resumesAt,
    new Date(NOW + 2 * HOUR + 20 * 60_000 + 13_000 + RESUME_MARGIN_MS)
      .toISOString(),
  );
  assertEquals(
    record(r, codex).wait?.limit?.resumesAt,
    new Date(NOW + 45 * 60_000 + RESUME_MARGIN_MS).toISOString(),
  );
  await r.host.stop();
});

Deno.test("a child on a provider whose every account is blocked is refused, saying until when", async () => {
  const r = await rig({ sandbox: false, providers: ["antigravity"] });
  const parent = await r.start();
  const gemini = r.host.describe().providers.find((p) =>
    p.id === "antigravity"
  )!;
  for (const profile of gemini.profiles) {
    r.store.writeLimit({
      profile,
      window: "five_hour",
      status: "rejected",
      utilization: 1,
      resetsAt: (NOW + 2 * HOUR) / 1000,
    });
  }
  const refused = await r.driver.tool(parent, "spawn_session", {
    prompt: "critique this",
    provider: "antigravity",
  });
  assertEquals(refused.isError, true);
  assertStringIncludes(refused.text, "at their usage limit until ~");
  assertStringIncludes(refused.text, "use another provider or wait");
  // Once it lifts, the child goes.
  r.clock.now += 2 * HOUR + 1000;
  const child = await r.spawn(parent, { provider: "antigravity" });
  assert(child);
  await r.host.stop();
});
