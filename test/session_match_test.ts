import { assertEquals } from "@std/assert";
import { rankSessions, sameRepo } from "../src/shared/session-match.ts";
import type { SessionRecord } from "../src/host/types.ts";

const NOW = Date.parse("2026-03-10T12:00:00Z");

function session(
  id: string,
  title: string,
  fields: Partial<SessionRecord> = {},
): SessionRecord {
  return {
    id,
    title,
    cwd: "/home/alice/Code/app",
    repoRoot: "/home/alice/Code/app",
    groupRoot: null,
    role: null,
    archived: false,
    status: "idle",
    updatedAt: "2026-03-10T10:00:00Z",
    ...fields,
  } as SessionRecord;
}

const glide = session("glide", "Connector glidepath check");
const other = session("other", "Fix the flaky login test");
const elsewhere = session("elsewhere", "Connector glidepath check", {
  cwd: "/home/alice/Code/site",
  repoRoot: "/home/alice/Code/site",
});
const worktree = session("tree", "Billing export to CSV", {
  cwd: "/home/alice/worktrees/app/billing",
  repoRoot: "/home/alice/Code/app",
});
const all = [glide, other, elsewhere, worktree];
const ids = (prompt: string, cwd = "/home/alice/Code/app", list = all) =>
  rankSessions(prompt, list, cwd, NOW).map((each) => each.session.id);

Deno.test("the session of the same work in the same repository ranks first", () => {
  const found = rankSessions(
    "Review the glidepath to the connector",
    all,
    "/home/alice/Code/app",
    NOW,
  );
  assertEquals(found.map((each) => each.session.id), ["glide"]);
  assertEquals(found[0].strong, true);
});

Deno.test("a session of another repository is never offered", () => {
  assertEquals(
    ids("Review the glidepath to the connector", "/home/alice/Code/site"),
    ["elsewhere"],
  );
  assertEquals(
    ids("Review the glidepath to the connector", "/home/alice/Code/other"),
    [],
  );
});

Deno.test("a worktree's session counts as its repository's", () => {
  assertEquals(ids("Export the billing data as CSV"), ["tree"]);
  assertEquals(sameRepo("/home/alice/Code/app/src", glide), true);
});

Deno.test("one word in common, or too short a prompt, offers nothing", () => {
  assertEquals(ids("Check the deploy script timing"), []);
  assertEquals(ids("connector glidepath"), []);
});

Deno.test("an archived session is offered while recent, not after", () => {
  const recent = session("recent", "Connector glidepath check", {
    archived: true,
    updatedAt: "2026-03-08T10:00:00Z",
  });
  const old = session("old", "Connector glidepath check", {
    archived: true,
    updatedAt: "2026-01-01T10:00:00Z",
  });
  assertEquals(
    ids("Review the connector glidepath again", undefined, [
      recent,
      old,
    ]),
    ["recent"],
  );
});

Deno.test("the goal counts, less than the title", () => {
  const goal = session("goal", "Release prep", {
    phase: { goal: "Ship the connector glidepath behind a flag" },
  });
  const found = rankSessions(
    "Ship the release with the connector glidepath",
    [goal, other],
    "/home/alice/Code/app",
    NOW,
  );
  assertEquals(found.map((each) => each.session.id), ["goal"]);
});

Deno.test("a session proposing to hand its work off is not offered", () => {
  const leaving = session("leaving", "Connector glidepath check", {
    awaits: {
      kind: "action",
      action: "Hand this off",
      approve: { act: "Hand this off", handoff: { to: "x", toTitle: "x" } },
    },
  });
  assertEquals(
    ids("Review the connector glidepath again", undefined, [
      leaving,
      glide,
    ]),
    ["glide"],
  );
});
