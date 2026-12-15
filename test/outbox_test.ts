import { assertEquals } from "@std/assert";
import { withRestoredFiles } from "../src/client/attachments.ts";
import { withRestoredText } from "../src/client/outbox.ts";

Deno.test("feedback that did not go comes back after what was typed since", () => {
  assertEquals(withRestoredText("", "bigger buttons"), "bigger buttons");
  assertEquals(withRestoredText("  ", "bigger buttons"), "bigger buttons");
  assertEquals(
    withRestoredText("and a search box\n", "bigger buttons"),
    "and a search box\n\nbigger buttons",
  );
  // Put back twice, it is there once.
  assertEquals(
    withRestoredText("bigger buttons", "bigger buttons"),
    "bigger buttons",
  );
  // Files sent alone leave the text as it is.
  assertEquals(withRestoredText("typed", ""), "typed");
});

Deno.test("files that did not go are attached again, once", () => {
  const a = { name: "a.png", size: 1, url: "data:image/png;base64,YQ==" };
  const b = { name: "b.png", size: 1, url: "data:image/png;base64,Yg==" };
  assertEquals(withRestoredFiles([], [a]), [a]);
  assertEquals(withRestoredFiles([b], [a, b]), [b, a]);
});
