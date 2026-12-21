import { assert, assertEquals } from "@std/assert";
import {
  clipboardHtml,
  copiesRich,
  COPY_MESSAGE,
  COPY_PLAIN,
  copyText,
  LIGHT_SCHEME,
  messageCopyText,
  plainCopyButton,
  splitCommand,
} from "../src/client/copy.ts";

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

Deno.test("messageCopyText copies a message's markdown, trimmed around it", () => {
  assertEquals(
    messageCopyText("**Done.** See `x`.\n\n- one\n- two\n\n"),
    "**Done.** See `x`.\n\n- one\n- two",
  );
  assertEquals(
    messageCopyText("\n\n    indented code\nnext  \n"),
    "    indented code\nnext",
  );
  assertEquals(messageCopyText("  hi"), "  hi");
  assertEquals(messageCopyText(""), "");
});

Deno.test("an id's copy button copies plain text, a message's rich", () => {
  const classes = (...names: string[]) => ({
    contains: (name: string) => names.includes(name),
  });
  assertEquals(copiesRich(classes(COPY_MESSAGE)), true);
  assertEquals(copiesRich(classes(COPY_MESSAGE, COPY_PLAIN)), false);
  assertEquals(copiesRich(classes("copy-code")), false);
  const button = plainCopyButton("abc-123", "id-copy");
  assertEquals(button.values.includes("abc-123"), true);
  assertEquals(
    button.values.some((value) =>
      typeof value === "string" && value.split(" ").includes(COPY_PLAIN) &&
      value.split(" ").includes("id-copy")
    ),
    true,
  );
});

Deno.test("the rich flavour goes on the clipboard asking for a light page", () => {
  // WebKit inlines the colours it draws the HTML in; a light page's are a
  // mail client's own, a dark one's paste as white text.
  const html = "<p>Hi <strong>there</strong></p>";
  assertEquals(clipboardHtml(html), LIGHT_SCHEME + html);
  assertEquals(LIGHT_SCHEME, "<style>:root{color-scheme:only light}</style>");
  assert(!/color:|class=|style=/.test(clipboardHtml(html)));
});
