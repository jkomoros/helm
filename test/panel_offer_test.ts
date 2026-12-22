/**
 * What a panel's page offers, and what helm's one Send does with it
 * (`src/client/panel-offer.ts`; docs/agent-panels.md, step 10).
 */

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  folds,
  offerLines,
  parseShown,
  readOffer,
  sendPlan,
  sendState,
  SETTLE_MS,
  type ShownOffer,
  takeOffer,
} from "../src/client/panel-offer.ts";
import { panelPage } from "../src/web/panel-page.ts";

const MAX = 64 * 1024;
const shown = (offer: ShownOffer["offer"], at = 0): ShownOffer => ({
  offer,
  at,
});

Deno.test("a frame's message offers a value, a label and what is missing", () => {
  assertEquals(
    readOffer(
      { helm: "offer", data: '{"pick":"B"}', label: " Use  this take " },
      MAX,
    ),
    { data: '{"pick":"B"}', label: "Use this take" },
  );
  assertEquals(
    readOffer(
      { helm: "offer", data: '{"pick":"again"}', missing: "Say why" },
      MAX,
    ),
    { data: '{"pick":"again"}', missing: "Say why" },
  );
  // No value and nothing missing takes the offer back.
  assertEquals(readOffer({ helm: "offer" }, MAX), null);
  assertEquals(readOffer({ helm: "offer", label: "Go" }, MAX), null);
  // Not an offer, not JSON, too long: dropped.
  assertEquals(readOffer({ helm: "size", height: 3 }, MAX), undefined);
  assertEquals(readOffer({ helm: "offer", data: "{" }, MAX), undefined);
  assertEquals(readOffer({ helm: "offer", data: 3 }, MAX), undefined);
  assertEquals(
    readOffer({ helm: "offer", data: JSON.stringify("x".repeat(40)) }, 20),
    undefined,
  );
  // A label is one short line, whatever the page gives.
  const long = readOffer(
    { helm: "offer", data: "1", label: "a\nb" + "c".repeat(100) },
    MAX,
  );
  assert(long && long.label!.length <= 40 && !long.label!.includes("\n"));
});

Deno.test("a page's own helm.send offers its value, and names no button", () => {
  assertEquals(
    readOffer({ helm: "send", data: '{"pick":2}', label: "Delete" }, MAX),
    { data: '{"pick":2}' },
  );
  assertEquals(readOffer({ helm: "send" }, MAX), undefined);
  // It can be sent once shown, as any offer.
  const kept = parseShown(takeOffer(null, { data: '{"pick":2}' }, 1000)!);
  assertEquals(sendPlan(kept, "", 1000 + SETTLE_MS), {
    kind: "send",
    data: '{"pick":2}',
  });
});

Deno.test("the same offer again keeps its time; another starts anew", () => {
  const first = parseShown(takeOffer(null, { data: "1", label: "Go" }, 100))!;
  assertEquals(first.at, 100);
  const again = parseShown(takeOffer(first, { data: "1", label: "Go" }, 900))!;
  assertEquals(again.at, 100);
  const other = parseShown(takeOffer(first, { data: "2", label: "Go" }, 900))!;
  assertEquals(other.at, 900);
  // What was sent stays marked until the page says something else.
  const sent = { ...first, sent: true };
  assertEquals(parseShown(takeOffer(sent, first.offer, 900))!.sent, true);
  assertEquals(
    parseShown(takeOffer(sent, { data: "2" }, 900))!.sent,
    undefined,
  );
  assertEquals(takeOffer(first, null, 900), null);
  assertEquals(parseShown("not json"), null);
  assertEquals(parseShown('{"pick":2}'), null);
  assertEquals(parseShown(undefined), null);
});

Deno.test("Send sends the value shown, with the user's words", () => {
  const at = shown({ data: '{"pick":"B"}', label: "Use this take" });
  assertEquals(sendPlan(at, "", 5000), {
    kind: "send",
    data: '{"pick":"B"}',
  });
  assertEquals(sendPlan(at, "  B, it breathes ", 5000), {
    kind: "send",
    data: '{"pick":"B"}',
    note: "B, it breathes",
  });
  // Words alone are enough.
  assertEquals(sendPlan(null, "none of these", 5000), {
    kind: "send",
    note: "none of these",
  });
  assertEquals(sendPlan(null, " ", 5000).kind, "refuse");
});

Deno.test("a page that offers nothing gets no line of helm's", () => {
  // A page that only shows something (a camera) says nothing: Send, off,
  // is enough.
  assertEquals(sendState(null, "", "Send"), {
    enabled: false,
    label: "Send",
    sends: "none",
    says: "",
  });
});

Deno.test("an incomplete offer cannot be sent; words alone still can", () => {
  const at = shown({ data: '{"pick":"again","why":""}', missing: "Say why" });
  const refused = sendPlan(at, "", 5000);
  assert(refused.kind === "refuse");
  assertStringIncludes(refused.why, "Say why");
  // Its value does not ride along with the words.
  assertEquals(sendPlan(at, "the mix is off", 5000), {
    kind: "send",
    note: "the mix is off",
  });
  const state = sendState(at, "", "Send answer");
  assertEquals([state.enabled, state.sends], [false, "none"]);
  assertStringIncludes(state.says, "Say why");
  const words = sendState(at, "the mix is off", "Send answer");
  assertEquals([words.enabled, words.sends, words.label], [
    true,
    "words",
    "Send answer",
  ]);
  assertStringIncludes(words.says, "words alone");
});

Deno.test("a value that changed as Send was pressed is not sent", () => {
  // Shown at 1000: a press before it has stood SETTLE_MS sends nothing.
  const at = shown({ data: '{"pay":"all"}' }, 1000);
  assertEquals(sendPlan(at, "", 1000 + SETTLE_MS - 1).kind, "refuse");
  assertEquals(sendPlan(at, "", 1000 + SETTLE_MS).kind, "send");
  // The pointer went down at 900 on another value; the page swapped it at
  // 1000, before the click landed at 2000: what is shown now was not what
  // was pressed.
  assertEquals(sendPlan(at, "", 2000, 900).kind, "refuse");
  // Swapped just before the pointer went down: not read either.
  assertEquals(sendPlan(at, "", 2000, 1100).kind, "refuse");
  // Shown long before the press: sent, and it is the value shown.
  assertEquals(sendPlan(at, "", 2000, 1900), {
    kind: "send",
    data: '{"pay":"all"}',
  });
  // The guard is on the page's value alone: words go at once.
  assertEquals(sendPlan(null, "hello", 0).kind, "send");
});

Deno.test("the button takes the page's label only when its value goes", () => {
  const at = shown({ data: "1", label: "Use these" });
  assertEquals(sendState(at, "", "Send"), {
    enabled: true,
    label: "Use these",
    sends: "page",
    says: "",
  });
  const both = sendState(at, "and this", "Send");
  assertEquals([both.sends, both.label], ["both", "Use these"]);
  assertStringIncludes(both.says, "and your words");
  assertEquals(sendState(shown({ data: "1" }), "", "Send").label, "Send");
  const none = sendState(null, "", "Send");
  assertEquals([none.enabled, none.sends], [false, "none"]);
  assertEquals(sendState(null, "hi", "Send").sends, "words");
});

Deno.test("the value reads as a name and a value a line, else as JSON", () => {
  assertEquals(
    offerLines(
      '{"order":["b","a"],"pick":null,"keep":[],"n":3,"ok":true,"note":"","cut":{"t":7.5},"deep":{"a":[1]}}',
    ),
    [
      { key: "order", text: "b, a" },
      { key: "pick", text: "(nothing)" },
      { key: "keep", text: "(none)" },
      { key: "n", text: "3" },
      { key: "ok", text: "yes" },
      { key: "note", text: "(empty)" },
      { key: "cut", text: "t: 7.5" },
      { key: "deep", text: '{"a":[1]}' },
    ],
  );
  assertEquals(offerLines('["a",{"b":1}]'), [{ text: '["a",{"b":1}]' }]);
  assertEquals(offerLines('"plain"'), [{ text: "plain" }]);
  assertEquals(offerLines("{}"), [{ text: "{}" }]);
  assert(!folds(offerLines('{"pick":"B","n":3}')));
  assert(folds(offerLines('{"a":1,"b":2,"c":3}')));
  assert(folds(offerLines(JSON.stringify({ why: "x".repeat(80) }))));
});

Deno.test("the page's bridge offers, and its kit's helm-send draws no button", () => {
  const page = panelPage("<helm-send label='Go'></helm-send>");
  // helm.offer posts an offer; helm.send still posts, as an older page's.
  assertStringIncludes(page, 'const message = { helm: "offer" };');
  assertStringIncludes(page, 'post({ helm: "send", data: text });');
  // The kit gathers the values at each change and offers them.
  assertStringIncludes(page, "helm.offer(values, { label, missing, auto });");
  assertStringIncludes(page, 'for (const type of ["input", "change"])');
  assert(!page.includes('hk-send"'), "no button of the page's own");
  assert(!/button[^\n]*hk-send/.test(page));
});
