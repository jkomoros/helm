// <helm-send>'s readiness: which required names are still empty, however
// require= lists them (docs/agent-panels.md, step 10).
import { assertEquals } from "@std/assert";
import { PANEL_KIT } from "../src/web/panel-kit.ts";
import { SEND_READY } from "../src/web/send-ready.ts";

type Values = Record<string, unknown>;
const { requiredNames, missingReason } = new Function(
  `${SEND_READY}; return { requiredNames, missingReason };`,
)() as {
  requiredNames: (text: string | null) => string[];
  missingReason: (v: Values, r: string | null, allowEmpty: boolean) => string;
};

Deno.test("require= takes names apart by spaces, commas, or both", () => {
  for (
    const text of ["front,back", "front, back", "front back", " front ,, back "]
  ) {
    assertEquals(requiredNames(text), ["front", "back"], text);
  }
  assertEquals(requiredNames(null), []);
  assertEquals(requiredNames(""), []);
  assertEquals(requiredNames("a a"), ["a"]);
});

Deno.test("both picked is ready, with no words typed", () => {
  assertEquals(
    missingReason({ front: "A", back: "1", notes: "" }, "front,back", false),
    "",
  );
});

Deno.test("the reason lists only what is still empty, apart by a comma and a space", () => {
  const values = { front: "A", back: null, notes: "" };
  assertEquals(
    missingReason(values, "front,back", false),
    "Still needed: back",
  );
  assertEquals(
    missingReason({ front: null, back: null }, "front back", false),
    "Still needed: front, back",
  );
});

Deno.test("an empty list or string counts as empty: ranks, checklists, multiple choices", () => {
  assertEquals(
    missingReason({ order: [], keep: ["x"] }, "order,keep", false),
    "Still needed: order",
  );
  assertEquals(
    missingReason({ order: ["a"], keep: ["x"] }, "order,keep", false),
    "",
  );
  // false (an unticked checkbox) is a value, as before.
  assertEquals(missingReason({ ok: false }, "ok", false), "");
});

Deno.test("an untouched page is not ready unless allow-empty", () => {
  assertEquals(
    missingReason({ a: "", b: [] }, null, false),
    "Nothing filled in yet",
  );
  assertEquals(missingReason({ a: "", b: [] }, null, true), "");
});

Deno.test("the kit carries the readiness check as it is tested", () => {
  assertEquals(PANEL_KIT.includes(SEND_READY.trim()), true);
});
