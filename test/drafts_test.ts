import { assertEquals } from "@std/assert";
import { type DraftField, Drafts } from "../src/client/drafts.ts";

function storage() {
  const items = new Map<string, string>();
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
  };
}

function field(draft: string, value = "", type = "textarea"): DraftField {
  return { type, value, checked: false, dataset: { draft } };
}

Deno.test("a keystroke is there after a reload, with no save step", () => {
  const store = storage();
  const box = field("message:a", "half a thou");
  new Drafts(store).record(box);

  const after = field("message:a");
  assertEquals(new Drafts(store).fill(after), true);
  assertEquals(after.value, "half a thou");
});

Deno.test("a box reused for another session shows that session's draft", () => {
  const drafts = new Drafts(storage());
  const box = field("message:a", "for a");
  drafts.record(box);
  box.dataset.draft = "message:b";
  drafts.fill(box);
  assertEquals(box.value, "");
  box.dataset.draft = "message:a";
  drafts.fill(box);
  assertEquals(box.value, "for a");
});

Deno.test("a field already filled is not overwritten by a render", () => {
  const drafts = new Drafts(storage());
  const box = field("message:a", "typed");
  drafts.record(box);
  box.value = "typed more";
  assertEquals(drafts.fill(box), false);
  assertEquals(box.value, "typed more");
});

Deno.test("a new field with no draft keeps its rendered default", () => {
  const box = field("new:cwd", "~/Code/helm", "text");
  assertEquals(new Drafts(storage()).fill(box), false);
  assertEquals(box.value, "~/Code/helm");
});

Deno.test("choosing a radio button records that the others are off", () => {
  const store = storage();
  const drafts = new Drafts(store);
  const one = field("held:1:0:x", "x", "radio");
  const two = field("held:1:0:y", "y", "radio");
  one.checked = true;
  drafts.record(one, [one, two]);
  one.checked = false;
  two.checked = true;
  drafts.record(two, [one, two]);
  const after = new Drafts(store);
  assertEquals(after.get("held:1:0:x"), false);
  assertEquals(after.get("held:1:0:y"), true);
});

Deno.test("clearing one draft leaves the others", () => {
  const store = storage();
  const drafts = new Drafts(store);
  drafts.set("message:a", "a");
  drafts.set("new:prompt", "b");
  drafts.clear("new:");
  const after = new Drafts(store);
  assertEquals(after.get("message:a"), "a");
  assertEquals(after.get("new:prompt"), undefined);
});

Deno.test("unreadable or refused storage does not break the page", () => {
  const drafts = new Drafts({
    getItem: () => "not json",
    setItem: () => {
      throw new Error("full");
    },
  });
  drafts.set("message:a", "kept in memory");
  assertEquals(drafts.get("message:a"), "kept in memory");
});
