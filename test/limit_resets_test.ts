// Usage-limit resets: read from each provider's usage answer, shown per
// account, spent only at the human's word, and a spend lets the account's
// paused sessions go (docs/limit-resets.md).
import { assertEquals, assertStringIncludes } from "@std/assert";
import { parseUsage } from "../src/host/antigravity.ts";
import { parseClaudeUsage } from "../src/host/claude-driver.ts";
import { parseCodexUsage } from "../src/host/codex-driver.ts";
import type { UsageReport } from "../src/host/driver.ts";
import { LIMIT_STOP_WINDOW } from "../src/host/limit-stop.ts";
import {
  parseAntigravityResets,
  parseClaudeResets,
  parseCodexResets,
} from "../src/host/resets.ts";
import type {
  HostNotification,
  ProfileLimit,
  ProfileResets,
} from "../src/host/types.ts";
import {
  resetCommand,
  resetConfirmLines,
  resetOfferLine,
  resetsBadge,
  resetSpendLine,
} from "../src/shared/usage.ts";
import { codexEvents } from "./fake-driver.ts";
import { cwd, rig, settle } from "./bus-rig.ts";

const NOW = Date.parse("2026-01-01T00:00:00Z");
const HOUR = 3_600_000;

// Each provider's report

const codexWindow = { usedPercent: 40, windowDurationMins: 10080, resetsAt: 1 };

Deno.test("Codex's reset credits: each one on offer, the soonest to expire first", () => {
  const native = {
    rateLimits: { primary: codexWindow },
    rateLimitResetCredits: {
      availableCount: 2,
      credits: [
        {
          id: "credit-late",
          resetType: "codexRateLimits",
          status: "available",
          grantedAt: 1767225600,
          expiresAt: 1769904000,
          title: "Full reset",
          description: "One free rate limit reset.",
        },
        {
          id: "credit-soon",
          status: "redeeming",
          expiresAt: 1767312000,
          title: "Full reset",
          description: null,
        },
        { id: "credit-used", status: "redeemed", title: "Full reset" },
      ],
    },
  };
  const resets = parseCodexResets(native)!;
  assertEquals(resets.available, 2);
  assertEquals(resets.offers.map((offer) => offer.id), [
    "credit-soon",
    "credit-late",
  ]);
  assertEquals(resets.offers[0].pending, true);
  assertEquals(resets.offers[1], {
    id: "credit-late",
    label: "Full reset",
    description: "One free rate limit reset.",
    count: 1,
    expiresAt: "2026-02-01T00:00:00.000Z",
  });
  // The usage report carries them beside the windows.
  assertEquals(parseCodexUsage(native)?.resets?.available, 2);
  // Only a count: one offer with no id. No word of credits: null.
  assertEquals(
    parseCodexResets({
      rateLimitResetCredits: { availableCount: 3, credits: null },
    })?.offers,
    [{
      id: null,
      label: "Reset",
      description: null,
      count: 3,
      expiresAt: null,
    }],
  );
  assertEquals(
    parseCodexResets({
      rateLimitResetCredits: { availableCount: 0, credits: [] },
    })?.available,
    0,
  );
  assertEquals(parseCodexResets({ rateLimits: {} }), null);
  assertEquals(parseCodexResets({ rateLimitResetCredits: "soon" }), null);
});

Deno.test("Antigravity's banked resets, by its CLI's own field names", () => {
  const data = {
    groups: [{
      buckets: [{
        id: "gemini-weekly",
        window: "weekly",
        remaining_fraction: 0.5,
        reset_time: "2026-01-05T00:00:00Z",
      }],
    }],
    banked_resets: [
      {
        reset_id: "banked-1",
        display_label: "Weekly reset",
        remaining_count: 2,
        expire_time: "2026-01-20T00:00:00Z",
        bucket_ids: ["gemini-weekly"],
        claimable: true,
      },
      {
        reset_id: "banked-2",
        display_label: "Five hour reset",
        ineligible_reason:
          "BANKED_QUOTA_RESET_INELIGIBLE_REASON_NOT_PLAN_MANAGER",
      },
      { reset_id: "banked-3", remaining_count: 0 },
    ],
  };
  const resets = parseAntigravityResets(data)!;
  assertEquals(resets.available, 3);
  assertEquals(resets.offers, [
    {
      id: "banked-1",
      label: "Weekly reset",
      description: null,
      count: 2,
      expiresAt: "2026-01-20T00:00:00.000Z",
    },
    {
      id: "banked-2",
      label: "Five hour reset",
      description: null,
      count: 1,
      expiresAt: null,
      blocked: "not plan manager",
    },
  ]);
  assertStringIncludes(resets.raw!, "banked-1");
  assertEquals(
    parseUsage(JSON.stringify({ command: { data } }))?.resets?.available,
    3,
  );
  // The CLI leaves the field out with none.
  assertEquals(parseAntigravityResets({ groups: [] }), null);
});

Deno.test("Claude's reset block is read tolerantly, and kept as it came", () => {
  const usage = (block: unknown) => ({
    rate_limits: {
      seven_day: { utilization: 40, resets_at: "2026-01-05T00:00:00Z" },
      cedar_ember: block,
    },
  });
  // None: the block is null, or lists nothing.
  assertEquals(parseClaudeResets(usage(null)), null);
  assertEquals(parseClaudeUsage(usage(null))?.resets, null);
  assertEquals(parseClaudeResets(usage({ resets: [] }))?.available, 0);
  // A list of kinds, whatever the list is called.
  const listed = parseClaudeResets(usage({
    resets: [
      { kind: "weekly", left: 2, expires_at: "2026-01-20T00:00:00Z" },
      { kind: "5-hour", remaining: 1, use_by: 1767312000 },
      { kind: "fable", left: 0 },
    ],
  }))!;
  assertEquals(listed.available, 3);
  assertEquals(
    listed.offers.map(({ label, count, expiresAt }) => [
      label,
      count,
      expiresAt,
    ]),
    [
      ["5-hour", 1, "2026-01-02T00:00:00.000Z"],
      ["weekly", 2, "2026-01-20T00:00:00.000Z"],
    ],
  );
  assertStringIncludes(listed.raw!, "weekly");
  // One record of its own.
  assertEquals(
    parseClaudeResets(usage({ type: "full", count: 1 }))?.offers[0].label,
    "full",
  );
  // A shape helm cannot read still shows as one reset, with the block.
  const unread = parseClaudeResets(usage("granted"))!;
  assertEquals(unread.available, 1);
  assertEquals(unread.offers[0].label, "Limit reset");
  assertEquals(unread.raw, '"granted"');
});

// The host

type Rig = Awaited<ReturnType<typeof rig>>;

const CODEX = "~/.codex";

/** A Codex account with one reset credit, which a spend uses up. */
function withCredit(r: Rig) {
  const codex = r.other("codex");
  const state = { credits: 1, spends: [] as (string | null)[] };
  codex.readUsage = () =>
    Promise.resolve<UsageReport>({
      limits: [{
        window: "seven_day",
        usedPercent: state.credits > 0 ? 100 : 0,
        resetsAt: new Date(NOW + 48 * HOUR).toISOString(),
        status: state.credits > 0 ? "rejected" : "allowed",
      }],
      resets: {
        available: state.credits,
        offers: state.credits > 0
          ? [{
            id: "credit-1",
            label: "Full reset",
            description: "One free reset.",
            count: 1,
            expiresAt: new Date(NOW + 240 * HOUR).toISOString(),
          }]
          : [],
      },
      native: null,
    });
  codex.spendReset = (_dir, offerId) => {
    state.spends.push(offerId);
    if (state.credits === 0) return Promise.resolve("noCredit");
    state.credits--;
    return Promise.resolve("reset");
  };
  return state;
}

const check = (r: Rig, profile: string) =>
  r.execute({ kind: "check-profile", profile });

Deno.test("an account's resets are told to the page, and only when they change", async () => {
  const r = await rig({ sandbox: false, providers: ["codex"] });
  const notes: HostNotification[] = [];
  r.host.subscribe((note) => notes.push(note));
  withCredit(r);
  await check(r, CODEX);
  await check(r, CODEX);
  const told = notes.filter((note) => note.type === "resets");
  assertEquals(told.length, 1);
  const resets = r.host.describe().resets?.[CODEX];
  assertEquals(resets?.available, 1);
  assertEquals(resets?.spendable, true);
  assertEquals(resets?.offers[0].label, "Full reset");
  await r.host.stop();
});

Deno.test("only the user spends a reset, and only where the provider offers a way", async () => {
  const r = await rig({ sandbox: false, providers: ["codex"] });
  const state = withCredit(r);
  await check(r, CODEX);
  const use = (extra: Record<string, unknown>) =>
    r.execute({
      kind: "use-reset",
      profile: CODEX,
      offerId: "credit-1",
      key: "k1",
      ...extra,
    });
  for (const issuedBy of ["session:id-1", "helm"]) {
    const refused = await use({ issuedBy });
    assertEquals(refused.status, "failed");
    assertEquals(refused.error?.code, "not-human");
  }
  // Claude's driver has no way to spend one.
  const claude = await use({ profile: "~/.claude" });
  assertEquals(claude.error?.code, "unsupported");
  // An offer the provider no longer lists is not asked for.
  const gone = await use({ offerId: "credit-9" });
  assertEquals(gone.error?.code, "gone");
  assertEquals(state.spends, []);
  await r.host.stop();
});

Deno.test("a spent reset unblocks the account and lets its paused sessions go", async () => {
  const r = await rig({ sandbox: false, providers: ["codex"] });
  const state = withCredit(r);
  const started = await r.execute({
    kind: "start",
    trustDirectory: true,
    cwd,
    prompt: "work",
    provider: "codex",
  });
  const id = started.sessionId!;
  const codex = r.other("codex");
  codex.emit(id, codexEvents.turnStarted(`thread-${id}`));
  codex.emit(
    id,
    codexEvents.turnCompleted(
      `thread-${id}`,
      "failed",
      "You've hit your usage limit. Try again in 2 days.",
    ),
  );
  await settle();
  const paused = () => r.host.listSessions().find((s) => s.id === id)!.wait;
  assertEquals(Date.parse(paused()!.limit!.resumesAt) > NOW + 47 * HOUR, true);
  await check(r, CODEX);

  const receipt = await r.execute({
    kind: "use-reset",
    profile: CODEX,
    offerId: "credit-1",
    key: "k1",
  });
  assertEquals(receipt.status, "succeeded", JSON.stringify(receipt));
  assertEquals(receipt.result, { outcome: "reset", resumed: 1 });
  assertEquals(state.spends, ["credit-1"]);
  // The stop helm recorded is cleared, and the pause is due now.
  assertEquals(
    r.host.limits().find((l) =>
      l.profile === CODEX && l.window === LIMIT_STOP_WINDOW
    )?.status,
    "allowed",
  );
  assertEquals(paused()!.limit!.resumesAt, new Date(NOW).toISOString());
  await r.host.waitWatch.tick();
  await settle();
  const woke = codex.calls.filter((call) =>
    call.method === "prompt" && call.id === id &&
    call.input.text.includes("Carry on where you stopped.")
  );
  assertEquals(woke.length, 1);
  // The page is shown the spend, and no reset is left.
  const resets = r.host.describe().resets?.[CODEX];
  assertEquals(resets?.available, 0);
  assertEquals(resets?.last?.outcome, "reset");
  assertEquals(resets?.last?.label, "Full reset");
  assertEquals(r.store.lastResetSpend(CODEX)?.outcome, "reset");
  await r.host.stop();
});

Deno.test("a provider that does not answer leaves the outcome unknown, on record", async () => {
  const r = await rig({ sandbox: false, providers: ["codex"] });
  withCredit(r);
  r.other("codex").spendReset = () => Promise.reject(new Error("timed out"));
  await check(r, CODEX);
  const receipt = await r.execute({
    kind: "use-reset",
    profile: CODEX,
    offerId: "credit-1",
    key: "k1",
  });
  assertEquals(receipt.error?.code, "unknown-outcome");
  assertEquals(r.store.lastResetSpend(CODEX)?.outcome, "unknown");
  await r.host.stop();
});

Deno.test("Resume all now: the user's word lets an account's paused sessions go", async () => {
  const r = await rig();
  const id = await r.start();
  r.driver.emit(id, {
    type: "result",
    subtype: "success",
    is_error: true,
    result: "You've hit your usage limit. Resets in 2h.",
  });
  await settle();
  const refused = await r.execute({
    kind: "resume-limit-queue",
    profile: "~/.claude",
    issuedBy: "session:id-1",
  });
  assertEquals(refused.error?.code, "not-human");
  const receipt = await r.execute({
    kind: "resume-limit-queue",
    profile: "~/.claude",
  });
  assertEquals(receipt.result, { resumed: 1 });
  await r.host.waitWatch.tick();
  await settle();
  const woke = r.driver.calls.filter((call) =>
    call.method === "prompt" && call.id === id &&
    call.input.text.includes("Carry on where you stopped.")
  );
  assertEquals(woke.length, 1);
  await r.host.stop();
});

// The page

Deno.test("the row's mark, the offer's line and the confirm step's words", () => {
  const resets: ProfileResets = {
    available: 3,
    spendable: true,
    offers: [
      {
        id: "a",
        label: "Full reset",
        description: null,
        count: 1,
        expiresAt: new Date(NOW + 5 * HOUR).toISOString(),
      },
      {
        id: "b",
        label: "weekly",
        description: null,
        count: 2,
        // Noon UTC, so the day reads the same in most time zones.
        expiresAt: new Date(NOW + (21 * 24 + 12) * HOUR).toISOString(),
        blocked: "not plan manager",
      },
    ],
  };
  const badge = resetsBadge(resets, NOW)!;
  assertEquals(badge.text, "↺3");
  // One expires within three days.
  assertEquals(badge.soon, true);
  assertStringIncludes(badge.title, "Full reset · expires in 5h");
  assertEquals(resetsBadge({ ...resets, available: 0, offers: [] }, NOW), null);
  assertEquals(resetsBadge(null, NOW), null);
  assertEquals(
    resetOfferLine(resets.offers[1], NOW),
    "weekly ×2 · expires Jan 22 · can't be used: not plan manager",
  );
  const limit = (over: Partial<ProfileLimit>): ProfileLimit => ({
    profile: "p",
    window: "seven_day",
    status: "allowed",
    utilization: 0.34,
    resetsAt: (NOW + 60 * HOUR) / 1000,
    updatedAt: new Date(NOW).toISOString(),
    ...over,
  });
  // Not at a limit: say so. At one: how long the reset would save.
  const idle = resetConfirmLines(resets.offers[0], resets, [limit({})], NOW);
  assertStringIncludes(idle[0], "not at a limit now");
  assertStringIncludes(idle[1], "34% used");
  assertStringIncludes(idle[2], "2 left after this");
  const blocked = resetConfirmLines(
    resets.offers[0],
    { available: 1 },
    [limit({
      status: "rejected",
      utilization: 1,
      resetsAt: (NOW + 40 * 60_000) / 1000,
    })],
    NOW,
  );
  assertStringIncludes(blocked[0], "lifts by itself in 40m");
  assertStringIncludes(blocked[2], "the last one");
});

Deno.test("where helm cannot spend one, the provider's own command; and what a spend came to", () => {
  assertEquals(resetCommand("claude", "~/.claude-work"), {
    command: "CLAUDE_CONFIG_DIR=~/.claude-work claude",
    then: "then type /limit-reset",
  });
  assertEquals(resetCommand("claude", "~/.claude")?.command, "claude");
  assertEquals(resetCommand("antigravity", "~/.gemini")?.command, "agy");
  assertEquals(resetCommand("codex", "~/.codex"), null);
  const at = new Date(NOW - 5 * 60_000).toISOString();
  assertEquals(
    resetSpendLine({ at, outcome: "reset", label: "Full reset" }, NOW),
    "Full reset used 5m ago: limits refilled.",
  );
  assertStringIncludes(
    resetSpendLine({ at, outcome: "nothingToReset", label: null }, NOW),
    "was not used 5m ago: nothing to reset",
  );
  assertStringIncludes(
    resetSpendLine({ at, outcome: "unknown", label: null }, NOW),
    "did not answer",
  );
});
