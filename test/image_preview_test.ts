import { assert, assertEquals } from "@std/assert";
import { type Box, placePreview } from "../src/client/image-preview.ts";

const view = { width: 1400, height: 900 };
const overlaps = (a: Box, b: Box) =>
  a.left < b.left + b.width && b.left < a.left + a.width &&
  a.top < b.top + b.height && b.top < a.top + a.height;
const onScreen = (box: Box, margin = 12) =>
  box.left >= margin && box.top >= margin &&
  box.left + box.width <= view.width - margin &&
  box.top + box.height <= view.height - margin;

Deno.test("a thumbnail on the left is shown large to its right, shape kept", () => {
  const thumb = { left: 40, top: 400, width: 160, height: 96 };
  const box = placePreview(thumb, { width: 2880, height: 1800 }, view);
  assert(box.left >= thumb.left + thumb.width);
  assert(!overlaps(box, thumb));
  assert(onScreen(box));
  assertEquals(box.width, 1400 - 200 - 24);
  assert(Math.abs(box.width / box.height - 1.6) < 0.01);
});

Deno.test("a thumbnail on the right (a sent message) is shown to its left", () => {
  const thumb = { left: 1200, top: 300, width: 160, height: 96 };
  const box = placePreview(thumb, { width: 1600, height: 1000 }, view);
  assert(box.left + box.width <= thumb.left);
  assert(!overlaps(box, thumb));
  assert(onScreen(box));
});

Deno.test("on a narrow screen it goes above or below, never over the thumbnail", () => {
  const phone = { width: 390, height: 844 };
  const thumb = { left: 200, top: 600, width: 160, height: 96 };
  const box = placePreview(thumb, { width: 1170, height: 2532 }, phone);
  assert(!overlaps(box, thumb));
  assert(box.top + box.height <= thumb.top);
  assert(box.left >= 12 && box.left + box.width <= phone.width - 12);
});

Deno.test("a small image is not blown up past its own size", () => {
  const thumb = { left: 40, top: 400, width: 160, height: 96 };
  const box = placePreview(thumb, { width: 300, height: 200 }, view);
  assertEquals([box.width, box.height], [300, 200]);
  assertEquals(box.top, 400 + 48 - 100);
});

Deno.test("near the window's foot it is kept on the screen", () => {
  const thumb = { left: 40, top: 840, width: 160, height: 50 };
  const box = placePreview(thumb, { width: 800, height: 600 }, view);
  assert(onScreen(box));
});
