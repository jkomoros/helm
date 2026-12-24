/**
 * Antigravity, as an ACP agent: the installed, unmodified `agy` on the login
 * it already holds. Everything here that is not ACP's was observed from
 * `agy` 1.5.31 on 2026-12-15.
 *
 * ACP does not say which models a login may use before a session exists, and
 * every `session/new` leaves a conversation behind in the user's own list, so
 * those questions go to `agy`'s subcommands. None of them spends quota.
 */

import type { AcpAgent, RunCli } from "./acp-driver.ts";
import type { UsageLimit, UsageReport } from "./driver.ts";
import { isRecord } from "./json-rpc.ts";
import { PROVIDERS } from "./providers.ts";
import { parseAntigravityResets } from "./resets.ts";
import type { ProfileAccount, ProfileDescription } from "./types.ts";

/** `agy models`: an id and a name on each line, a tab between. */
export function parseModels(text: string): ProfileDescription["models"] {
  return text.split("\n").flatMap((line) => {
    const [id, label] = line.split("\t").map((part) => part.trim());
    // Which of them `agy` would choose itself, it does not say.
    return id && label
      ? [{
        id,
        resolved: id,
        label,
        description: "",
        secondary: false,
        default: false,
      }]
      : [];
  });
}

/** `agy login --status`: `Signed in as me@example.com (Google OAuth).` */
export function parseAccount(text: string): ProfileAccount | null {
  const email = /^Signed in as (\S+@\S+)/m.exec(text)?.[1];
  return email ? { email, plan: null, organization: null } : null;
}

const WINDOWS: Record<string, string> = {
  "5h": "five-hour",
  weekly: "seven-day",
};

/**
 * `agy usage --json`. Its models share limits in groups; the buckets of any
 * group but Gemini's keep the group's prefix (`3p-5h` is `3p-five-hour`).
 */
export function parseUsage(text: string): UsageReport | null {
  const native: unknown = JSON.parse(text);
  const command = isRecord(native) && isRecord(native.command)
    ? native.command
    : {};
  const data = isRecord(command.data) ? command.data : {};
  const groups = Array.isArray(data.groups) ? data.groups.filter(isRecord) : [];
  const limits = groups.flatMap((group) =>
    Array.isArray(group.buckets) ? group.buckets.filter(isRecord) : []
  ).flatMap((bucket): UsageLimit[] => {
    const left = bucket.remaining_fraction;
    if (typeof bucket.id !== "string" || typeof left !== "number") return [];
    const own = String(bucket.window);
    const prefix = bucket.id.split("-")[0];
    return [{
      window: `${prefix === "gemini" ? "" : `${prefix}-`}${
        WINDOWS[own] ?? own
      }`,
      usedPercent: (1 - left) * 100,
      resetsAt: typeof bucket.reset_time === "string"
        ? bucket.reset_time
        : null,
      status: left > 0 ? "allowed" : "rejected",
    }];
  });
  return limits.length > 0
    ? { limits, resets: parseAntigravityResets(data), native }
    : null;
}

export const ANTIGRAVITY: AcpAgent = {
  id: "antigravity",
  name: "Antigravity",
  args: ["acp"],
  modes: Object.keys(PROVIDERS.antigravity.modes),
  // Keys would let a session run on one rather than on the login, and the
  // CLI's own variables belong to an Antigravity session helm may be in.
  strippedEnv: [/^GEMINI_API_KEY$/, /^GOOGLE_API_KEY$/, /^ANTIGRAVITY_/],
  sessionMeta: ({ instructions }) =>
    instructions
      ? { antigravity: { systemPrompt: { append: instructions } } }
      : undefined,
  async describe(run: RunCli): Promise<ProfileDescription> {
    const [models, status] = await Promise.all([
      run(["models"]).then(parseModels),
      // Models without an account are still worth having. `--status` fails
      // (exits 1) when no one is signed in.
      run(["login", "--status"]).catch(() => null),
    ]);
    return {
      models,
      account: status === null ? null : parseAccount(status),
      signedIn: status !== null,
    };
  },
  usage: (run: RunCli) => run(["usage", "--json"]).then(parseUsage),
};
