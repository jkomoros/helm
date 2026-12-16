import { assertEquals } from "@std/assert";
import { copyText, splitCommand } from "../src/client/copy.ts";

Deno.test("copyText drops the one newline a fenced block ends with", () => {
  assertEquals(copyText("deno task test\n"), "deno task test");
  assertEquals(copyText("a\nb\n\n"), "a\nb\n");
  assertEquals(copyText("no newline"), "no newline");
  assertEquals(copyText(""), "");
});

Deno.test("splitCommand takes a shell command out of a tool's input", () => {
  assertEquals(
    splitCommand({ command: "ls -la", description: "List files" }),
    { command: "ls -la", rest: { description: "List files" } },
  );
  assertEquals(splitCommand({ command: "pwd" }), {
    command: "pwd",
    rest: undefined,
  });
  assertEquals(splitCommand({ file_path: "/x" }), {
    command: undefined,
    rest: { file_path: "/x" },
  });
  assertEquals(splitCommand({ command: ["bash", "-lc", "ls"] }), {
    command: undefined,
    rest: { command: ["bash", "-lc", "ls"] },
  });
  assertEquals(splitCommand(null), { command: undefined, rest: null });
});
