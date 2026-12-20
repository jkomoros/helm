// Which homes the page lists, and their addresses (src/client/home.ts).
import { assertEquals } from "@std/assert";
import { homeHash, homesOf, parseHome, repoName } from "../src/client/home.ts";
import type { OpenPanel } from "../src/host/types.ts";

function panel(
  id: string,
  sessionId: string,
  repo?: string,
  createdAt = "2026-01-01T00:00:00.000Z",
): OpenPanel {
  return {
    id,
    sessionId,
    title: `Panel ${id}`,
    revision: 1,
    dataSeq: 0,
    sends: [],
    createdAt,
    updatedAt: createdAt,
    ...(repo ? { home: { repo } } : {}),
  };
}

Deno.test("the page lists a repository's home while its session is in view and not archived", () => {
  const sessions = new Map([
    ["lead", { id: "lead", title: "Lead", archived: false }],
    ["old", { id: "old", title: "Old lead", archived: true }],
    ["notes", { id: "notes", title: "Notes", archived: false }],
  ]);
  const homes = homesOf([
    panel("p1", "lead", "/Users/alice/Code/app"),
    // An ordinary panel is no home.
    panel("p2", "lead"),
    // An archived session's home goes with it.
    panel("p3", "old", "/Users/alice/Code/other"),
    // A session the page does not hold (another workspace) is left out.
    panel("p4", "gone", "/Users/alice/Code/third"),
    panel("p5", "notes", "/Users/alice/Code/Atlas"),
  ], (id) => sessions.get(id));
  assertEquals(homes.map((home) => [repoName(home.repo), home.panel.id]), [
    ["app", "p1"],
    ["Atlas", "p5"],
  ]);
  assertEquals(homes[0].session.title, "Lead");
});

Deno.test("a home's address names its repository, and only such an address is one", () => {
  const repo = "/Users/alice/Code/my app";
  assertEquals(parseHome(homeHash(repo)), repo);
  assertEquals(parseHome("#/s/abc"), null);
  assertEquals(parseHome("#/home/"), null);
  assertEquals(parseHome("#/home/%E0%A4%A"), null);
});
