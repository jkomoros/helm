// A turn cut off by a lost network connection: helm pauses the session,
// and resumes it with backoff once the machine has a network again.
import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import type { InputOrigin } from "../src/host/types.ts";
import { Store } from "../src/host/store.ts";
import {
  hasNetwork,
  isNetworkError,
  MAX_NETWORK_RESUMES,
  NETWORK_BACKOFF_MS,
  networkErrorText,
  networkNoticeText,
} from "../src/host/network-stop.ts";
import { waitLine } from "../src/client/attention.ts";
import { acpEvents, claudeEvents, codexEvents } from "./fake-driver.ts";
import { cwd, rig, settle } from "./bus-rig.ts";

type Rig = Awaited<ReturnType<typeof rig>>;

const NOW = Date.parse("2026-01-01T00:00:00Z");
const MINUTE = 60_000;

const record = (r: Rig, id: string) =>
  r.host.listSessions().find((s) => s.id === id)!;

const given = (r: Rig, id: string) =>
  r.driver.calls.flatMap((call) =>
    call.method === "prompt" && call.id === id
      ? [{ text: call.input.text, origin: call.input.origin as InputOrigin }]
      : []
  );

function cutOff(r: Rig, id: string) {
  for (const event of claudeEvents.networkError()) r.driver.emit(id, event);
}

async function tickAt(r: Rig, at: number) {
  r.clock.now = at;
  await r.host.waitWatch.tick();
  await settle();
}

// Recognising it

Deno.test("each provider's connection errors are network stops", () => {
  for (
    const text of [
      "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)",
      "API Error: Connection error.",
      "API Error: Request timed out.",
      "stream disconnected before completion: error sending request for url",
      "fetch failed",
      "request to https://api.example.com failed, reason: getaddrinfo EAI_AGAIN api.example.com",
      "connect ECONNREFUSED 10.0.0.1:443",
      "OAuth token refresh failed: getaddrinfo ENOTFOUND auth.example.com",
      "read ECONNRESET",
    ]
  ) assert(isNetworkError(text), text);
});

Deno.test("a usage limit, a sign-in failure or a refusal is not a network stop", () => {
  for (
    const text of [
      "You've hit your usage limit. Resets in 2h.",
      "API Error: 401 authentication_error: OAuth token has expired",
      "API Error: 403 forbidden",
      "Invalid API key · Please run /login",
      "I can't help with that.",
      "prompt is too long: context window exceeded",
      "API Error: 529 overloaded",
    ]
  ) assert(!isNetworkError(text), text);
});

Deno.test("a Codex error it will retry is no turn end; ACP's details are read", () => {
  assertEquals(
    networkErrorText(
      "error",
      codexEvents.error("t", "Reconnecting… 1/5", true),
    ),
    null,
  );
  assertStringIncludes(
    networkErrorText("result", codexEvents.networkFailed("t"))!,
    "stream disconnected",
  );
  assertStringIncludes(
    networkErrorText("result", acpEvents.networkFailed())!,
    "ENOTFOUND",
  );
});

Deno.test("only a short API Error as the last words is a CLI's notice", () => {
  assert(networkNoticeText("API Error: Connection error."));
  assertEquals(
    networkNoticeText("The build failed with ECONNREFUSED; I fixed it."),
    null,
  );
  assertEquals(networkNoticeText("API Error: 401 unauthorized"), null);
  assert(networkNoticeText(
    "\n⚠ There was a network issue connecting to the server, please try " +
      "again.\n",
  ));
  assertEquals(
    networkNoticeText("⚠ The tests failed: 3 of them hit ENOTFOUND."),
    null,
  );
  assertEquals(
    networkNoticeText(
      "There was a network issue connecting to the server, I retried it.",
    ),
    null,
  );
  assertEquals(networkNoticeText("⚠ You have exhausted your quota."), null);
});

Deno.test("a machine with only loopback, link-local or a tailnet's addresses has no network", () => {
  const iface = (family: "IPv4" | "IPv6", address: string) =>
    ({ family, address }) as Deno.NetworkInterfaceInfo;
  assertEquals(
    hasNetwork(() => [
      iface("IPv4", "127.0.0.1"),
      iface("IPv6", "::1"),
      iface("IPv6", "fe80::1"),
      iface("IPv4", "100.101.102.103"),
      iface("IPv6", "fd7a:115c::1"),
      iface("IPv4", "169.254.3.4"),
    ]),
    false,
  );
  assertEquals(hasNetwork(() => [iface("IPv4", "192.168.1.20")]), true);
  assertEquals(
    hasNetwork(() => {
      throw new Error("no");
    }),
    null,
  );
});

// Pausing and resuming

Deno.test("a turn the network cut off is paused, and resumed with the carry-on prompt", async () => {
  const r = await rig();
  const id = await r.start();
  cutOff(r, id);
  await settle();
  const paused = record(r, id);
  assertEquals(paused.status, "idle");
  assertEquals(paused.wait?.network?.attempt, 1);
  assertEquals(
    paused.wait?.network?.resumesAt,
    new Date(NOW + NETWORK_BACKOFF_MS[0]).toISOString(),
  );
  assertEquals(paused.wait?.user, false);
  assertStringIncludes(waitLine(paused.wait!, NOW), "Cut off by the network");
  await tickAt(r, NOW + NETWORK_BACKOFF_MS[0]);
  const woke = given(r, id);
  assertEquals(woke.length, 1);
  assertStringIncludes(woke[0].text, "cut off by a lost network connection");
  assertStringIncludes(woke[0].text, "Carry on where you stopped.");
  await r.host.stop();
});

Deno.test("a pause due while the machine has no network is held until it has", async () => {
  let online: boolean | null = false;
  const r = await rig({ online: () => online });
  const id = await r.start();
  cutOff(r, id);
  await settle();
  await tickAt(r, NOW + 30 * MINUTE);
  assertEquals(given(r, id).length, 0);
  assertEquals(record(r, id).wait?.network?.offline, true);
  assertStringIncludes(waitLine(record(r, id).wait!, NOW), "when it's back");
  online = true;
  await tickAt(r, NOW + 31 * MINUTE);
  assertEquals(given(r, id).length, 1);
  await r.host.stop();
});

Deno.test("stops in a row back off, and past the cap the session is left for the user", async () => {
  const r = await rig();
  const id = await r.start();
  let at = NOW;
  for (let attempt = 1; attempt <= MAX_NETWORK_RESUMES; attempt++) {
    cutOff(r, id);
    await settle();
    const wait = record(r, id).wait;
    assertEquals(wait?.network?.attempt, attempt);
    assertEquals(
      Date.parse(wait!.network!.resumesAt) - at,
      NETWORK_BACKOFF_MS[attempt - 1],
    );
    at = Date.parse(wait!.network!.resumesAt);
    await tickAt(r, at);
    assertEquals(given(r, id).length, attempt);
  }
  cutOff(r, id);
  await settle();
  assertEquals(record(r, id).wait, undefined);
  // A turn the user gave starts the count afresh.
  await r.execute({ kind: "prompt", sessionId: id, text: "go on" });
  await settle();
  cutOff(r, id);
  await settle();
  assertEquals(record(r, id).wait?.network?.attempt, 1);
  await r.host.stop();
});

Deno.test("a usage limit's stop is a limit's pause, not the network's", async () => {
  const r = await rig();
  const id = await r.start();
  r.driver.emit(id, {
    type: "result",
    subtype: "success",
    is_error: true,
    result: "You've hit your usage limit. Resets in 2h.",
  });
  await settle();
  assert(record(r, id).wait?.limit);
  assertEquals(record(r, id).wait?.network, undefined);
  await r.host.stop();
});

Deno.test("an agent's own words about a network error are no stop", async () => {
  const r = await rig();
  const id = await r.start();
  r.finish(id, "npm install failed with ENOTFOUND, so I vendored it.");
  await settle();
  assertEquals(record(r, id).wait, undefined);
  await r.host.stop();
});

Deno.test("Codex's and Gemini's network stops pause their sessions too", async () => {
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
  r.other("antigravity").emit(gemini, acpEvents.networkFailed());
  // Its other shape: a warning as the turn's last words, then end_turn.
  const notice = await start("antigravity");
  for (const event of acpEvents.networkNotice()) {
    r.other("antigravity").emit(notice, event);
  }
  const codex = await start("codex");
  r.other("codex").emit(codex, codexEvents.turnStarted(`thread-${codex}`));
  r.other("codex").emit(
    codex,
    codexEvents.error(`thread-${codex}`, "Reconnecting… 1/5", true),
  );
  r.other("codex").emit(codex, codexEvents.networkFailed(`thread-${codex}`));
  await settle();
  assertEquals(record(r, gemini).wait?.network?.attempt, 1);
  assertEquals(record(r, notice).wait?.network?.attempt, 1);
  assertEquals(record(r, codex).wait?.network?.attempt, 1);
  await r.host.stop();
});

Deno.test("Don't resume ends the pause; Resume now resumes it at once", async () => {
  const r = await rig();
  const id = await r.start();
  cutOff(r, id);
  await settle();
  await r.execute({ kind: "wait", sessionId: id, action: "wake" });
  await settle();
  assertEquals(given(r, id).length, 1);
  assertStringIncludes(given(r, id)[0].text, "Resumed by the user");

  const other = await r.start("another");
  cutOff(r, other);
  await settle();
  await r.execute({ kind: "wait", sessionId: other, action: "stop" });
  assertEquals(record(r, other).wait, undefined);
  await tickAt(r, NOW + 60 * MINUTE);
  assertEquals(given(r, other).length, 0);
  await r.host.stop();
});

// Its parent

Deno.test("a child the network cut off reports the resumed turn, not the error", async () => {
  const r = await rig();
  const parent = await r.start();
  const child = await r.spawn(parent);
  r.finish(parent, "spawned it");
  await settle();
  r.driver.calls = [];
  cutOff(r, child);
  await settle();
  const toParent = () =>
    r.driver.calls.filter((call) =>
      call.method === "prompt" && call.id === parent
    ).map((call) => JSON.stringify(call));
  assertEquals(toParent(), []);
  await tickAt(r, NOW + NETWORK_BACKOFF_MS[0]);
  assertEquals(given(r, child).length, 1);
  r.finish(child, "CHILD-DONE");
  await settle();
  const reports = toParent();
  assertEquals(reports.length, 1);
  assertStringIncludes(reports[0], "CHILD-DONE");
  assert(!reports[0].includes("ENOTFOUND"));
  await r.host.stop();
});

Deno.test("a parent waiting on a child the network cut off keeps waiting", async () => {
  const r = await rig();
  const parent = await r.start();
  const child = await r.spawn(parent);
  const waiting = r.driver.tool(parent, "wait_for_session", {
    sessionId: child,
    timeoutSeconds: 30,
  });
  await settle();
  cutOff(r, child);
  await settle();
  await tickAt(r, NOW + NETWORK_BACKOFF_MS[0]);
  r.finish(child, "CHILD-DONE");
  await settle();
  const outcome = await waiting;
  assertStringIncludes(outcome.text, "CHILD-DONE");
  await r.host.stop();
});

Deno.test("a stop in the log when helm starts is paused then", async () => {
  let storeNow = NOW;
  const store = new Store(":memory:", () => new Date(storeNow));
  const first = await rig({ store });
  const id = await first.start();
  first.finish(id, "done");
  await settle();
  await first.host.stop();
  // Logged while no helm watched: the next start finds it.
  store.appendEvent(id, {
    source: "provider",
    kind: "result",
    role: "system",
    text: "API Error: Connection error.",
    toolName: null,
    toolUseId: null,
    parentToolUseId: null,
    native: {
      type: "result",
      subtype: "success",
      is_error: true,
      result: "API Error: Connection error.",
    },
  });
  store.updateSession(id, { status: "idle" });
  const second = await rig({ store });
  assertEquals(record(second, id).wait?.network?.attempt, 1);
  await second.host.stop();
  // One older than a few hours is the user's to see, not resumed.
  const third = await rig({ store });
  const old = await third.start("old");
  third.finish(old, "done");
  await settle();
  await third.host.stop();
  storeNow = NOW - 7 * 3_600_000;
  store.appendEvent(old, {
    source: "provider",
    kind: "result",
    role: "system",
    text: "API Error: Connection error.",
    toolName: null,
    toolUseId: null,
    parentToolUseId: null,
    native: {
      type: "result",
      subtype: "success",
      is_error: true,
      result: "API Error: Connection error.",
    },
  });
  storeNow = NOW;
  const fourth = await rig({ store });
  assertEquals(record(fourth, old).wait, undefined);
  await fourth.host.stop();
});

Deno.test("another turn starting ends the pause, and its end is reported", async () => {
  const r = await rig();
  const parent = await r.start();
  const child = await r.spawn(parent);
  r.finish(parent, "spawned it");
  await settle();
  cutOff(r, child);
  await settle();
  assert(record(r, child).wait?.network);
  r.driver.calls = [];
  await r.driver.tool(parent, "send_message", { to: child, text: "go on" });
  await settle();
  assertEquals(record(r, child).wait, undefined);
  r.finish(child, "CHILD-DONE");
  await settle();
  assert(
    r.driver.calls.some((call) =>
      call.method === "prompt" && call.id === parent &&
      JSON.stringify(call).includes("CHILD-DONE")
    ),
  );
  // No resume follows.
  await tickAt(r, NOW + 60 * MINUTE);
  assertEquals(
    given(r, child).filter((g) => g.text.includes("network")).length,
    0,
  );
  await r.host.stop();
});

Deno.test("a park the pause replaced is named in the resume prompt", async () => {
  const r = await rig();
  const id = await r.start();
  const parked = await r.driver.tool(id, "park_until", {
    conditions: [{ kind: "time", at: "3h" }],
    summary: "PR #12 merged",
  });
  assertEquals(parked.isError, false, parked.text);
  cutOff(r, id);
  await settle();
  await tickAt(r, NOW + NETWORK_BACKOFF_MS[0]);
  assertStringIncludes(given(r, id)[0].text, "PR #12 merged");
  await r.host.stop();
});

Deno.test("a pause held offline still ends at its deadline", async () => {
  const r = await rig({ online: () => false });
  const id = await r.start();
  cutOff(r, id);
  await settle();
  await tickAt(r, NOW + 2 * 86_400_000);
  assertEquals(record(r, id).wait, undefined);
  assertEquals(given(r, id).length, 0);
  await r.host.stop();
});

Deno.test("the error the network cut a turn off on is not its answer: the resumed turn's is", async () => {
  const r = await rig();
  const id = await r.start("what broke?");
  cutOff(r, id);
  await settle();
  assertEquals(r.host.sessionOverview(id)!.answers ?? [], []);
  await tickAt(r, NOW + NETWORK_BACKOFF_MS[0]);
  r.finish(id, "The cache was stale.");
  await settle();
  const answers = r.host.sessionOverview(id)!.answers!;
  assertEquals(answers.length, 1);
  assertEquals(answers[0].asked, "what broke?");
  await r.host.stop();
});
