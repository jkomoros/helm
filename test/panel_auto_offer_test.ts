/**
 * A page whose edits send themselves, on helm's page: what an offer leaves
 * of its sending, what Send does beside it, and the wait that makes a run
 * of changes one message (`src/client/panel-offer.ts`; docs/agent-panels.md,
 * "Edits that send themselves").
 */

import { assert, assertEquals } from "@std/assert";
import {
  autoSays,
  autoState,
  AutoWaits,
  parseShown,
  readOffer,
  sendPlan,
  sendState,
  SETTLE_MS,
  type ShownOffer,
  takeOffer,
} from "../src/client/panel-offer.ts";
import { PANEL_KIT } from "../src/web/panel-kit.ts";
import { panelPage } from "../src/web/panel-page.ts";

const MAX = 64 * 1024;
const shown = (data: string, extra: Partial<ShownOffer> = {}): ShownOffer => ({
  offer: { data, auto: true },
  at: 0,
  ...extra,
});

Deno.test("a page's auto offer is read, and changes what counts as the same offer", () => {
  const offer = readOffer({ helm: "offer", data: "[1]", auto: true }, MAX)!;
  assertEquals(offer, { data: "[1]", auto: true });
  // Only true counts.
  assertEquals(readOffer({ helm: "offer", data: "[1]", auto: 1 }, MAX), {
    data: "[1]",
  });
  const kept = parseShown(takeOffer(null, { data: "[1]" }, 5));
  const again = parseShown(takeOffer(kept, offer, 9))!;
  assertEquals(again.at, 9);
});

Deno.test("the user's change waits to go; the agent's own and one already sent do not", () => {
  const facts = { user: true, asks: false };
  assertEquals(autoState(shown("[1]"), null, facts), "waiting");
  // Made by the page alone (data the agent pushed, a restore).
  assertEquals(
    autoState(shown("[1]"), null, { ...facts, user: false }),
    "agent",
  );
  // Back to what was last sent: nothing to send.
  assertEquals(
    autoState(shown("[1]"), null, { ...facts, lastSent: "[1]" }),
    "sent",
  );
  // The same offer again stands where it stood.
  const before = shown("[1]", { auto: "sent" });
  assertEquals(autoState(shown("[1]"), before, facts), "sent");
  // A question, a page that is not auto, or a value not ready: as any offer.
  assertEquals(
    autoState(shown("[1]"), null, { ...facts, asks: true }),
    undefined,
  );
  assertEquals(
    autoState({ offer: { data: "[1]" }, at: 0 }, null, facts),
    undefined,
  );
  assertEquals(
    autoState(
      { offer: { data: "[]", auto: true, missing: "Pick one" }, at: 0 },
      null,
      facts,
    ),
    undefined,
  );
});

Deno.test("helm's chrome says a quiet word, and Send is for words beside an auto page", () => {
  assertEquals(autoSays("waiting"), "Will send in a moment");
  assertEquals(autoSays("sending"), "Sending\u2026");
  assertEquals(autoSays("sent"), "Sent to the agent");
  assertEquals(autoSays("agent"), "");
  assertEquals(autoSays(undefined), "");
  // Sent already: Send waits for words, and says nothing of the page.
  const sent = shown('{"queue":["b","a"]}', { auto: "sent" });
  assertEquals(sendState(sent, "", "Send"), {
    enabled: false,
    label: "Send",
    sends: "none",
    says: "",
  });
  assertEquals(sendState(sent, "why b?", "Send").sends, "words");
  assertEquals(sendPlan(sent, "why b?", 10_000), {
    kind: "send",
    note: "why b?",
  });
  // A change still waiting goes along with the words, as one message.
  const waiting = shown('{"queue":["b","a"]}', { auto: "waiting" });
  assertEquals(sendState(waiting, "why b?", "Send").sends, "both");
  assertEquals(sendPlan(waiting, "why b?", SETTLE_MS + 1), {
    kind: "send",
    data: '{"queue":["b","a"]}',
    note: "why b?",
  });
});

Deno.test("a run of quick changes is one send, after the last has settled", async () => {
  const sent: string[] = [];
  const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
  const waits = new AutoWaits((id) => sent.push(id), 300);
  // Three reorders in quick succession: each starts the wait again.
  waits.wait("p");
  await sleep(10);
  waits.wait("p");
  await sleep(10);
  waits.wait("p");
  assert(waits.has("p"));
  assertEquals(sent, []);
  // Waits for what it checks, not for a time.
  const deadline = Date.now() + 8_000;
  while (sent.length === 0 && Date.now() < deadline) await sleep(10);
  assertEquals(sent, ["p"]);
  assert(!waits.has("p"));
  await sleep(400);
  assertEquals(sent, ["p"]);
  // A page going away sends what waits at once; a cancelled wait sends
  // nothing.
  waits.wait("q");
  waits.wait("r");
  waits.cancel("r");
  waits.flush();
  assertEquals(sent, ["p", "q"]);
  assert(!waits.has("q"));
});

Deno.test("the bridge says auto, and whether the user just changed something by hand", () => {
  const page = panelPage("<p>x</p>");
  assert(
    page.includes("if (options && options.auto === true) message.auto = true;"),
  );
  assert(page.includes("message.user = true"));
  assert(page.includes("handAt = Date.now();"));
});

Deno.test("<helm-send> sends by itself for ranks and checklists, unless manual; words and choices wait unless auto", () => {
  assert(PANEL_KIT.includes('sender.hasAttribute("manual")'));
  assert(PANEL_KIT.includes('sender.hasAttribute("auto")'));
  assert(
    PANEL_KIT.includes(
      "named.every((node) => node instanceof Rank || node instanceof Checklist)",
    ),
  );
  assert(PANEL_KIT.includes("helm.offer(values, { label, missing, auto });"));
});
