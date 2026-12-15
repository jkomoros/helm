import { assert, assertEquals, assertThrows } from "@std/assert";
import { base64Of, filesIn, refusal } from "../src/client/attachments.ts";
import { safeName } from "../src/host/attachments.ts";
import {
  MAX_ATTACHED_BYTES,
  MAX_ATTACHED_FILES,
  parseClientMessage,
} from "../src/web/protocol.ts";

Deno.test("an attached file's name cannot lead out of its directory", () => {
  assertEquals(safeName("Screenshot 1.png"), "Screenshot-1.png");
  assertEquals(safeName("../../.ssh/config"), "config");
  assertEquals(safeName("..\\..\\x.txt"), "x.txt");
  assertEquals(safeName(".."), "file");
  assertEquals(safeName("a\nb]\u0000.png"), "a-b-.png");
  assert(safeName("x".repeat(300) + ".png").endsWith(".png"));
});

Deno.test("the page refuses too many files, or too much", () => {
  assertEquals(refusal([], [{ size: MAX_ATTACHED_BYTES }]), null);
  assert(refusal([{ size: 1 }], [{ size: MAX_ATTACHED_BYTES }]));
  assert(refusal([], Array(MAX_ATTACHED_FILES + 1).fill({ size: 1 })));
});

Deno.test("a data URL gives up its base64, if it has any", () => {
  assertEquals(base64Of("data:image/png;base64,QUJD"), "QUJD");
  assertEquals(base64Of("data:"), "");
});

Deno.test("text that brings a picture of itself is pasted as text", () => {
  const paste = (...types: string[]) =>
    filesIn(
      {
        types,
        files: [new File(["x"], "image.png")],
      } as unknown as DataTransfer,
    ).length;
  assertEquals(paste("Files"), 1);
  assertEquals(paste("text/html", "Files"), 1);
  assertEquals(paste("text/plain", "text/html", "Files"), 0);
});

Deno.test("the server checks attached files itself", () => {
  const parse = (files: unknown) =>
    parseClientMessage(
      JSON.stringify({
        type: "command",
        command: { id: "c", kind: "feedback", text: "", files },
      }),
      "local",
    );
  parse([{ name: "a.png", data: "QUJD" }]);
  parse(undefined);
  assertThrows(() => parse([{ name: "a.png", data: "not base64!" }]));
  assertThrows(() => parse([{ data: "QUJD" }]));
  assertThrows(() => parse(Array(11).fill({ name: "a", data: "" })));
  const large = "A".repeat(Math.ceil(MAX_ATTACHED_BYTES * 4 / 3) + 4);
  assertThrows(() => parse([{ name: "a", data: large }]));
});
