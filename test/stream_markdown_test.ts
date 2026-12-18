import { assertEquals } from "@std/assert";
import { streamableMarkdown } from "../src/client/stream-markdown.ts";

Deno.test("plain prose streams as it comes, word by word", () => {
  assertEquals(streamableMarkdown("Hello wor"), "Hello wor");
  assertEquals(
    streamableMarkdown("First line.\nSecond li"),
    "First line.\nSecond li",
  );
});

Deno.test("an open code fence is closed, so its block keeps its look", () => {
  assertEquals(
    streamableMarkdown("Look:\n```ts\nconst a = 1;\nconst b"),
    "Look:\n```ts\nconst a = 1;\nconst b\n```",
  );
  assertEquals(
    streamableMarkdown("```\nx\n"),
    "```\nx\n```",
  );
  // A closed fence is left alone, and what follows streams as prose.
  assertEquals(
    streamableMarkdown("```\nx\n```\nAfter **bo"),
    "```\nx\n```\nAfter ",
  );
  // Inside a fence, nothing is held back as unclosed markdown.
  assertEquals(
    streamableMarkdown("~~~\nlet s = `a **b"),
    "~~~\nlet s = `a **b\n~~~",
  );
});

Deno.test("a table waits for its separator row, then grows a row at a time", () => {
  assertEquals(streamableMarkdown("Intro\n| a | b |"), "Intro");
  assertEquals(streamableMarkdown("Intro\n| a | b |\n|--"), "Intro");
  assertEquals(
    streamableMarkdown("Intro\n| a | b |\n|---|---|\n| 1 |"),
    "Intro\n| a | b |\n|---|---|",
  );
  assertEquals(
    streamableMarkdown("| a | b |\n| --- | --- |\n| 1 | 2 |\nAfter"),
    "| a | b |\n| --- | --- |\n| 1 | 2 |\nAfter",
  );
});

Deno.test("an unclosed bold, code span or link is held back until it closes", () => {
  assertEquals(streamableMarkdown("Say **bold"), "Say ");
  assertEquals(streamableMarkdown("Say **bold** and"), "Say **bold** and");
  assertEquals(streamableMarkdown("Run `deno task"), "Run ");
  assertEquals(streamableMarkdown("Run `a` then `b"), "Run `a` then ");
  // `**` inside a code span is code, not bold.
  assertEquals(streamableMarkdown("Use `**` for"), "Use `**` for");
  assertEquals(streamableMarkdown("See [the docs](http"), "See ");
  assertEquals(
    streamableMarkdown("See [the docs](http://x) now"),
    "See [the docs](http://x) now",
  );
  // A task box or bracketed word is plain text, not a link.
  assertEquals(streamableMarkdown("- [x] done and"), "- [x] done and");
  // Only the line still arriving is held: whole lines are drawn as written.
  assertEquals(streamableMarkdown("a **b\nc"), "a **b\nc");
});
