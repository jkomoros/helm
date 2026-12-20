// The Needs you card of a question whose body is a page: which open panel
// it is, that it is drawn once, what the card says, and when the frame is
// made (src/client/panel-question.ts; docs/agent-panels.md, step 5).
import { assertEquals } from "@std/assert";
import type { OpenPanel, SessionRecord } from "../src/host/types.ts";
import {
  drawsFrame,
  panelState,
  questionFacts,
  questionPanel,
  splitPanels,
  waited,
} from "../src/client/panel-question.ts";

const panel = (id: string, over: Partial<OpenPanel> = {}): OpenPanel => ({
  id,
  sessionId: "s1",
  title: `Panel ${id}`,
  revision: 1,
  dataSeq: 0,
  sends: [],
  createdAt: "2026-03-01T10:00:00.000Z",
  updatedAt: "2026-03-01T10:00:00.000Z",
  ...over,
});

const asking = (
  id: string,
): Pick<SessionRecord, "asks" | "awaits"> => ({
  asks: true,
  awaits: { kind: "action", action: `Answer the panel “${id}”`, panel: id },
});

Deno.test("the open panel a session parked on is its question; any other is not", () => {
  const panels = [panel("p1"), panel("p2")];
  assertEquals(questionPanel(asking("p2"), panels)?.id, "p2");
  // Answered or closed: no panel to draw, so the plain card stands.
  assertEquals(questionPanel(asking("gone"), panels), null);
  // Not asking (the user answered; the record has not caught up with it).
  assertEquals(
    questionPanel({ ...asking("p2"), asks: false }, panels),
    null,
  );
  // Waiting on something else, or on nothing.
  assertEquals(
    questionPanel({
      asks: true,
      awaits: { kind: "action", action: "Run a command" },
    }, panels),
    null,
  );
  assertEquals(
    questionPanel({ asks: true, awaits: { kind: "plan", mark: 3 } }, panels),
    null,
  );
  assertEquals(questionPanel({ asks: true }, panels), null);
});

Deno.test("a question's panel is drawn once: by its card, and not among the panels left open", () => {
  const panels = [panel("p1"), panel("p2"), panel("p3")];
  const split = splitPanels(asking("p2"), panels);
  assertEquals(split.question?.id, "p2");
  assertEquals(split.rest.map((each) => each.id), ["p1", "p3"]);
  // Every panel is in exactly one of the two, whatever the session asks.
  for (
    const session of [asking("p1"), asking("gone"), { asks: false }]
  ) {
    const { question, rest } = splitPanels(session, panels);
    assertEquals(
      [...(question ? [question.id] : []), ...rest.map((each) => each.id)]
        .sort(),
      ["p1", "p2", "p3"],
    );
  }
});

Deno.test("the card's frame keeps what the page saved under the open panel's key, wherever it is drawn", () => {
  // The question card is the open panel's card, so the state a page saved
  // in the session's view is what the card's frame is given, and back.
  const frame = {
    dataset: { panel: "p2" },
    closest: (selector: string) => selector === ".open-panel" ? {} : null,
  } as unknown as HTMLElement;
  assertEquals(panelState(frame), "panel:p2:state");
});

Deno.test("the card says who asks, how long it has waited and what for", () => {
  const now = Date.parse("2026-03-04T12:00:00.000Z");
  const facts = questionFacts(
    {
      title: "Cut the trailer",
      wait: {
        id: "w1",
        summary: " the opening shot picked ",
        parkedAt: "2026-03-01T11:00:00.000Z",
        deadline: "2026-03-08T11:00:00.000Z",
        user: true,
        conditions: [],
        next: null,
      },
    },
    panel("p1"),
    now,
  );
  assertEquals(facts, {
    session: "Cut the trailer",
    waited: "3d",
    since: "2026-03-01T11:00:00.000Z",
    summary: "the opening shot picked",
  });
  // Past its deadline the wait is gone and the ask stays: counted from
  // when the panel was opened, with no summary.
  assertEquals(questionFacts({ title: "Cut the trailer" }, panel("p1"), now), {
    session: "Cut the trailer",
    waited: "3d",
    since: "2026-03-01T10:00:00.000Z",
  });
});

Deno.test("how long, in the largest whole unit", () => {
  const at = Date.parse("2026-03-01T10:00:00.000Z");
  const since = "2026-03-01T10:00:00.000Z";
  assertEquals(waited(since, at + 30_000), "now");
  assertEquals(waited(since, at + 12 * 60_000), "12m");
  assertEquals(waited(since, at + 5 * 3_600_000), "5h");
  assertEquals(waited(since, at + 47 * 3_600_000), "47h");
  assertEquals(waited(since, at + 49 * 3_600_000), "2d");
  assertEquals(waited("not a date", at), "now");
});

Deno.test("on a phone the frame is made when the sheet first opens, and kept when it is put away", () => {
  // A wide screen: in the card, always.
  assertEquals(
    drawsFrame({ compact: false, fullScreen: false, opened: false }),
    true,
  );
  // A phone: not until the sheet opens.
  assertEquals(
    drawsFrame({ compact: true, fullScreen: false, opened: false }),
    false,
  );
  assertEquals(
    drawsFrame({ compact: true, fullScreen: true, opened: true }),
    true,
  );
  // Put away: the same frame stays, so nothing typed in it is lost.
  assertEquals(
    drawsFrame({ compact: true, fullScreen: false, opened: true }),
    true,
  );
});
