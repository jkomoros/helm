import { assertEquals } from "@std/assert";
import { ANTIGRAVITY } from "../src/host/antigravity.ts";
import { claudeSignedIn, parseClaudeUsage } from "../src/host/claude-driver.ts";
import {
  codexSignedIn,
  codexWindows,
  describeCodexAccount,
  parseCodexUsage,
} from "../src/host/codex-driver.ts";

Deno.test("Claude is signed in with an account, a key or another backend", () => {
  assertEquals(
    claudeSignedIn({ email: "a@example.com", subscriptionType: "max" }),
    true,
  );
  assertEquals(claudeSignedIn({ apiKeySource: "ANTHROPIC_API_KEY" }), true);
  assertEquals(claudeSignedIn({ apiProvider: "bedrock" }), true);
  // What accountInfo reports before `claude auth login`.
  assertEquals(claudeSignedIn({}), false);
  assertEquals(
    claudeSignedIn({ apiProvider: "firstParty", tokenSource: "none" }),
    false,
  );
});

Deno.test("Claude's /usage answer gives its plan windows", () => {
  const report = parseClaudeUsage({
    subscription_type: "max",
    rate_limits_available: true,
    rate_limits: {
      five_hour: { utilization: 12, resets_at: "2026-12-16T22:00:00Z" },
      seven_day: { utilization: 100, resets_at: "2026-12-20T00:00:00Z" },
      seven_day_oauth_apps: null,
      seven_day_opus: null,
    },
  });
  assertEquals(report?.limits, [
    {
      window: "five_hour",
      usedPercent: 12,
      resetsAt: "2026-12-16T22:00:00Z",
      status: "allowed",
    },
    {
      window: "seven_day",
      usedPercent: 100,
      resetsAt: "2026-12-20T00:00:00Z",
      status: "rejected",
    },
  ]);
  // An API key has no plan limits; a changed shape gives nothing.
  assertEquals(
    parseClaudeUsage({ rate_limits_available: false, rate_limits: null }),
    null,
  );
  assertEquals(parseClaudeUsage("odd"), null);
});

Deno.test("Codex is signed out when account/read has none and needs one", () => {
  const chatgpt = {
    account: { type: "chatgpt", email: "a@example.com", planType: "pro" },
    requiresOpenaiAuth: true,
  };
  assertEquals(codexSignedIn(chatgpt), true);
  assertEquals(describeCodexAccount(chatgpt), {
    email: "a@example.com",
    plan: "pro",
    organization: null,
  });
  assertEquals(
    codexSignedIn({ account: null, requiresOpenaiAuth: true }),
    false,
  );
  // A provider that needs no OpenAI login: not known to be signed out.
  assertEquals(
    codexSignedIn({ account: null, requiresOpenaiAuth: false }),
    null,
  );
  assertEquals(codexSignedIn(undefined), null);
});

Deno.test("Codex's rate-limit read gives every bucket's windows", () => {
  const snapshot = (limitId: string, used: number) => ({
    limitId,
    primary: {
      usedPercent: used,
      windowDurationMins: 300,
      resetsAt: 1_800_000_000,
    },
    secondary: { usedPercent: 5, windowDurationMins: 10080, resetsAt: null },
    rateLimitReachedType: null,
  });
  const report = parseCodexUsage({
    rateLimits: snapshot("codex", 30),
    rateLimitsByLimitId: {
      codex: snapshot("codex", 30),
      other: snapshot("other", 50),
    },
  });
  assertEquals(report?.limits.map((each) => [each.window, each.usedPercent]), [
    ["five_hour", 30],
    ["seven_day", 5],
    ["other_five_hour", 50],
    ["other_seven_day", 5],
  ]);
  assertEquals(report?.limits[0].resetsAt, "2027-01-15T08:00:00.000Z");
  // Without the by-id view, the single snapshot.
  assertEquals(
    parseCodexUsage({ rateLimits: snapshot("codex", 1) })?.limits.length,
    2,
  );
  assertEquals(
    codexWindows({ ...snapshot("codex", 99), rateLimitReachedType: "x" })[0]
      .status,
    "rejected",
  );
});

Deno.test("Antigravity is signed out when `login --status` fails", async () => {
  const run = (signedIn: boolean) => (args: string[]) =>
    args[0] === "models"
      ? Promise.resolve("")
      : signedIn
      ? Promise.resolve("Signed in as a@example.com\n")
      : Promise.reject(new Error("exit 1"));
  const inside = await ANTIGRAVITY.describe(run(true));
  assertEquals([inside.signedIn, inside.account?.email], [
    true,
    "a@example.com",
  ]);
  const outside = await ANTIGRAVITY.describe(run(false));
  assertEquals([outside.signedIn, outside.account], [false, null]);
});
