import { assertEquals } from "@std/assert";
import { keepTyping } from "../src/client/keep-typing.ts";

/** A press on `target` in a composer whose box is `box`. */
function press(
  { softKeyboard, focused, onButton }: {
    softKeyboard: boolean;
    focused: boolean;
    onButton: boolean;
  },
): boolean {
  const box = { tag: "textarea" };
  const composer = { querySelector: () => box };
  const target = { closest: () => (onButton ? {} : null) };
  let prevented = false;
  const event = {
    currentTarget: composer,
    target,
    preventDefault: () => prevented = true,
  } as unknown as Event;
  const doc = {
    activeElement: focused ? box : null,
    documentElement: { dataset: softKeyboard ? { softKeyboard: "" } : {} },
  } as unknown as Document;
  keepTyping(event, doc);
  return prevented;
}

Deno.test("a press on a composer button keeps the box focused while typing on the soft keyboard", () => {
  assertEquals(
    press({ softKeyboard: true, focused: true, onButton: true }),
    true,
  );
});

Deno.test("a press is left alone off the soft keyboard, off the box, or off a button", () => {
  assertEquals(
    press({ softKeyboard: false, focused: true, onButton: true }),
    false,
  );
  assertEquals(
    press({ softKeyboard: true, focused: false, onButton: true }),
    false,
  );
  assertEquals(
    press({ softKeyboard: true, focused: true, onButton: false }),
    false,
  );
});
