import { assert, assertEquals } from "@std/assert";
import {
  type Blurrable,
  dismissKeyboard,
} from "../src/client/dismiss-keyboard.ts";

const stub = () => {
  const element = {
    blurs: 0,
    blur() {
      element.blurs++;
    },
  };
  return element;
};

Deno.test("on a touch screen a send lets go of the field and the button", () => {
  const field = stub();
  const button = stub();
  assert(dismissKeyboard(field, { touch: true, active: button }));
  assertEquals([field.blurs, button.blurs], [1, 1]);
});

Deno.test("the field focused is let go of once", () => {
  const field = stub();
  assert(dismissKeyboard(field, { touch: true, active: field }));
  assertEquals(field.blurs, 1);
});

Deno.test("with no field named, whatever has focus is let go of", () => {
  const active = stub();
  assert(dismissKeyboard(undefined, { touch: true, active }));
  assertEquals(active.blurs, 1);
});

Deno.test("with a keyboard and mouse the field keeps focus", () => {
  const field = stub();
  const active: Blurrable = field;
  assert(!dismissKeyboard(field, { touch: false, active }));
  assertEquals(field.blurs, 0);
});
