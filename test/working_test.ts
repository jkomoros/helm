import { assertEquals } from "@std/assert";
import { workingReport } from "../src/web/working.ts";

Deno.test("a restart counts working and listening sessions of every provider", () => {
  const at = (minute: number) =>
    `2026-01-01T00:${String(minute).padStart(2, "0")}:00.000Z`;
  const report = workingReport([
    { title: "claude", status: "working", archived: false, updatedAt: at(1) },
    { title: "codex", status: "working", archived: false, updatedAt: at(4) },
    { title: "gemini", status: "listening", archived: false, updatedAt: at(3) },
    { title: "newest", status: "working", archived: false, updatedAt: at(5) },
    { title: "asking", status: "waiting", archived: false, updatedAt: at(9) },
    { title: "idle", status: "idle", archived: false, updatedAt: at(9) },
    { title: "gone", status: "working", archived: true, updatedAt: at(9) },
  ]);
  assertEquals(report, { count: 4, titles: ["newest", "codex", "gemini"] });
});

Deno.test("nothing running asks nothing", () => {
  assertEquals(workingReport([]), { count: 0, titles: [] });
});
