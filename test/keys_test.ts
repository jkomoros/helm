import { assert, assertEquals } from "@std/assert";
import {
  chordAction,
  type ChordNode,
  isSendChord,
} from "../src/client/keys.ts";

const key = (
  over: Partial<Parameters<typeof isSendChord>[0]> = {},
) => ({
  key: "Enter",
  metaKey: false,
  ctrlKey: false,
  isComposing: false,
  ...over,
});

Deno.test("Cmd- or Ctrl-Return is the chord; plain Return is not", () => {
  assert(isSendChord(key({ metaKey: true })));
  assert(isSendChord(key({ ctrlKey: true })));
  assert(!isSendChord(key()));
  assert(!isSendChord(key({ shiftKey: true } as never)));
  assert(!isSendChord(key({ key: "a", metaKey: true })));
});

Deno.test("Return that ends an IME composition never sends", () => {
  assert(!isSendChord(key({ metaKey: true, isComposing: true })));
  assert(!isSendChord(key({ metaKey: true, keyCode: 229 })));
});

function node(
  tagName: string,
  options: {
    type?: string;
    form?: boolean;
    scope?: { disabled: boolean } | null;
  },
  log: string[],
): ChordNode {
  return {
    tagName,
    type: options.type,
    form: options.form ? { requestSubmit: () => log.push("submit") } : null,
    closest: (selector) => {
      assertEquals(selector, "[data-chord]");
      const scope = options.scope;
      if (!scope) return null;
      return {
        querySelector: () => ({
          disabled: scope.disabled,
          click: () => log.push("click"),
        }),
      };
    },
  };
}

Deno.test("a box in a form submits the form", () => {
  const log: string[] = [];
  chordAction(node("TEXTAREA", { form: true }, log))?.();
  chordAction(node("INPUT", { type: "text", form: true }, log))?.();
  assertEquals(log, ["submit", "submit"]);
});

Deno.test("a box outside a form presses its scope's send button", () => {
  const log: string[] = [];
  chordAction(node("INPUT", { scope: { disabled: false } }, log))?.();
  assertEquals(log, ["click"]);
});

Deno.test("nothing is pressed while the send button is disabled", () => {
  const log: string[] = [];
  assertEquals(
    chordAction(node("TEXTAREA", { scope: { disabled: true } }, log)),
    undefined,
  );
});

Deno.test("a box in no form and no scope, or no box, does nothing", () => {
  const log: string[] = [];
  assertEquals(chordAction(node("TEXTAREA", {}, log)), undefined);
  assertEquals(chordAction(node("BUTTON", { form: true }, log)), undefined);
  assertEquals(
    chordAction(node("INPUT", { type: "checkbox", form: true }, log)),
    undefined,
  );
  assertEquals(chordAction(null), undefined);
  assertEquals(log, []);
});
