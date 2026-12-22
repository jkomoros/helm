import {
  assert,
  assertEquals,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import {
  BOARD_KIND,
  BoardError,
  BoardFold,
  composeBoard,
  conflictOf,
  parseBoard,
  patchBoard,
  pullRef,
} from "../src/host/board.ts";
import { boardLine, doneOf, openByDefault } from "../src/client/board-view.ts";
import { boardSessions } from "../src/client/dashboard-view.ts";
import type { EventRecord, SessionRecord } from "../src/host/types.ts";
import { rig, settle } from "./bus-rig.ts";

const sample = {
  title: "Rollout",
  state: "Two workstreams under way",
  sections: [
    {
      title: "Backend",
      items: [
        { text: "Schema change", state: "done", pr: "acme/app#12" },
        { id: "api", text: "API endpoint", state: "doing" },
      ],
    },
    {
      title: "Docs",
      items: ["Write the guide", { text: "Review", state: "dropped" }],
    },
  ],
  blockers: ["Waiting on a design review"],
};

Deno.test("parseBoard: ids from text, defaults, refs and bounds", () => {
  const board = parseBoard(sample);
  assertEquals(board.sections[0].items.map((each) => each.id), [
    "schema-change",
    "api",
  ]);
  assertEquals(board.sections[1].items[0], {
    id: "write-the-guide",
    text: "Write the guide",
    state: "todo",
  });
  assertEquals(board.blockers, ["Waiting on a design review"]);
  assertEquals(
    pullRef("https://github.com/acme/app/pull/7/files"),
    "acme/app#7",
  );
  assertEquals(pullRef("not a pr"), null);
  assertThrows(
    () => parseBoard({ ...sample, sections: [] }),
    BoardError,
  );
  assertThrows(
    () =>
      parseBoard({
        title: "x",
        sections: [{ title: "a", items: [{ text: "t", state: "started" }] }],
      }),
    BoardError,
    "todo, doing",
  );
  assertThrows(
    () =>
      parseBoard({
        title: "x",
        sections: [{ title: "a", items: [{ text: "t", pr: "12" }] }],
      }),
    BoardError,
    "owner/name#N",
  );
  assertThrows(
    () =>
      parseBoard({
        title: "x",
        sections: [{ title: "a", items: [{ text: "t", url: "javascript:1" }] }],
      }),
    BoardError,
  );
  // Two items of the same text get ids of their own.
  const twice = parseBoard({
    title: "x",
    sections: [{ title: "a", items: ["Same", "Same"] }],
  });
  assertEquals(twice.sections[0].items.map((each) => each.id), [
    "same",
    "same-2",
  ]);
});

Deno.test("patchBoard: changes items by id and names the ids it knows", () => {
  const board = parseBoard(sample);
  const { board: next, touched } = patchBoard(board, {
    updates: [{
      item: "api",
      state: "done",
      note: "shipped",
      pr: "acme/app#13",
    }],
    blockers: [],
    state: "Docs left",
  });
  const api = next.sections[0].items[1];
  assertEquals(api.state, "done");
  assertEquals(api.note, "shipped");
  assertEquals(api.pr, "acme/app#13");
  assertEquals(next.blockers, undefined);
  assertEquals(next.state, "Docs left");
  assertEquals(touched, ["api"]);
  // The original is untouched.
  assertEquals(board.sections[0].items[1].state, "doing");
  // A new id with a section and text is added; remove takes one off; the
  // text of one changes; a list sent as JSON text is read as the list.
  const grown = patchBoard(board, {
    updates: JSON.stringify([
      { item: "ios", section: "Clients", text: "iOS client", state: "doing" },
      { item: "schema-change", remove: true },
      { item: "api", text: "Public API" },
    ]),
  }).board;
  assertEquals(grown.sections.map((each) => each.title), [
    "Backend",
    "Docs",
    "Clients",
  ]);
  assertEquals(grown.sections[2].items[0].id, "ios");
  assertEquals(grown.sections[0].items.map((each) => each.text), [
    "Public API",
  ]);
  assertEquals(
    parseBoard({ ...sample, sections: JSON.stringify(sample.sections) })
      .sections.length,
    2,
  );
  assertThrows(
    () => patchBoard(board, { updates: [{ item: "nope", state: "done" }] }),
    BoardError,
    "schema-change, api",
  );
});

Deno.test("conflictOf: the live state disagreeing with the agent's", () => {
  assertEquals(
    conflictOf("doing", {
      session: { title: "c", status: "archived" },
    }),
    "its session is archived",
  );
  assertEquals(
    conflictOf("doing", {
      pull: { state: "merged", checks: "passing", url: "u", title: "t" },
    }),
    "its PR merged",
  );
  assertEquals(
    conflictOf("done", {
      pull: { state: "open", checks: "pending", url: "u", title: "t" },
    }),
    "its PR is still open",
  );
  assertEquals(
    conflictOf("done", {
      pull: { state: "merged", checks: "passing", url: "u", title: "t" },
    }),
    null,
  );
  assertEquals(conflictOf("doing", undefined), null);
  // A child that finished and reported since the board was last ticked.
  const reported = {
    session: {
      title: "c",
      status: "idle" as const,
      reportAt: "2026-12-02T00:00:00.000Z",
    },
  };
  assertEquals(
    conflictOf("doing", reported, "2026-12-01T00:00:00.000Z"),
    "its session reported since",
  );
  assertEquals(
    conflictOf("doing", reported, "2026-12-03T00:00:00.000Z"),
    null,
  );
});

const event = (seq: number, native: unknown): EventRecord => ({
  seq,
  ts: "2026-12-01T00:00:00.000Z",
  sessionId: "s",
  source: "helm",
  kind: BOARD_KIND,
  role: "system",
  text: null,
  toolName: null,
  toolUseId: null,
  parentToolUseId: null,
  native,
} as unknown as EventRecord);

Deno.test("composeBoard: fills live state, counts, and turns since", () => {
  const fold = new BoardFold();
  fold.apply(event(5, { board: parseBoard(sample), op: "set" }));
  const board = composeBoard(fold, {
    session: () => null,
    pull: (ref) =>
      ref === "acme/app#12"
        ? { state: "open", checks: "pending", url: "u", title: "t" }
        : null,
  }, [3, 6, 9])!;
  assertEquals(board.counts.done, 1);
  assertEquals(board.counts.dropped, 1);
  assertEquals(board.turnsAgo, 2);
  assertEquals(board.conflicts, 1);
  assertEquals(board.sections[0].items[0].conflict, "its PR is still open");
  assertEquals(doneOf(board.counts), "1/3");
  assertEquals(fold.glance()?.total, 3);
  // Cleared, there is none; only helm's own events count.
  fold.apply(
    { ...event(6, { board: null, op: "clear" }), source: "claude" } as never,
  );
  assert(fold.board());
  fold.apply(event(7, { board: null, op: "clear" }));
  assertEquals(fold.board(), null);
});

Deno.test("board view: lines and rows that open by themselves", () => {
  assertEquals(
    boardLine({
      title: "Rollout",
      done: 14,
      total: 22,
      blocked: 2,
      at: "2026-12-01T00:00:00.000Z",
    }),
    "Rollout · 14/22 done · 2 blocked",
  );
  const counts = {
    todo: 2,
    doing: 0,
    blocked: 0,
    waiting: 0,
    done: 1,
    dropped: 0,
  };
  assertEquals(openByDefault({ title: "a", items: [], counts }), false);
  assertEquals(
    openByDefault({ title: "a", items: [], counts: { ...counts, doing: 1 } }),
    true,
  );
  const record = (id: string, blocked: number, at: string) =>
    ({
      id,
      archived: false,
      phase: { board: { title: id, done: 0, total: 1, blocked, at } },
    }) as unknown as SessionRecord;
  assertEquals(
    boardSessions([
      record("a", 0, "2026-12-02"),
      record("b", 1, "2026-12-01"),
      record("c", 0, "2026-12-03"),
      { id: "d", archived: false } as unknown as SessionRecord,
    ]).map((each) => each.id),
    ["b", "c", "a"],
  );
});

Deno.test("set_status_board: set, patch, live child, row glance, clear", async () => {
  const r = await rig();
  const id = await r.start();
  const child = await r.spawn(id);
  await settle();
  const none = await r.driver.tool(id, "set_status_board", {
    updates: [{ item: "x", state: "done" }],
  });
  assertEquals(none.isError, true);
  assertStringIncludes(none.text, "no board yet");
  const set = await r.driver.tool(id, "set_status_board", {
    title: "Rollout",
    sections: [{
      title: "Build",
      items: [
        { id: "part", text: "Do the part", state: "doing", session: child },
        { text: "Land it" },
      ],
    }],
  });
  assertEquals(set.isError, false, set.text);
  assertStringIncludes(set.text, "part [doing] Do the part");
  let board = r.host.sessionOverview(id)!.board!;
  assertEquals(board.title, "Rollout");
  const item = board.sections[0].items[0];
  assertEquals(item.live?.session?.status, "working");
  assertEquals(item.conflict, undefined);
  // The row carries it in a line, for the dashboard.
  let row = r.host.listSessions().find((s) => s.id === id)!;
  assertEquals(row.phase?.board?.done, 0);
  assertEquals(row.phase?.board?.total, 2);

  // The child archived while the board still says doing: both shown.
  const archived = await r.execute({
    kind: "archive",
    sessionId: child,
    archived: true,
  });
  assertEquals(archived.status, "succeeded", JSON.stringify(archived));
  board = r.host.sessionOverview(id)!.board!;
  assertEquals(board.sections[0].items[0].live?.session?.status, "archived");
  assertEquals(board.sections[0].items[0].conflict, "its session is archived");
  assertEquals(board.conflicts, 1);

  const patched = await r.driver.tool(id, "set_status_board", {
    updates: [{ item: "part", state: "done" }],
  });
  assertEquals(patched.isError, false, patched.text);
  board = r.host.sessionOverview(id)!.board!;
  assertEquals(board.counts.done, 1);
  assertEquals(board.conflicts, 0);
  row = r.host.listSessions().find((s) => s.id === id)!;
  assertEquals(row.phase?.board?.done, 1);
  // The same again writes nothing.
  const kinds = () => r.kinds(id).filter((kind) => kind === BOARD_KIND).length;
  const before = kinds();
  await r.driver.tool(id, "set_status_board", {
    updates: [{ item: "part", state: "done" }],
  });
  assertEquals(kinds(), before);

  const mixed = await r.driver.tool(id, "set_status_board", {
    title: "Renamed",
    updates: [{ item: "part", state: "done" }],
  });
  assertEquals(mixed.isError, true);
  const unknown = await r.driver.tool(id, "set_status_board", {
    updates: [{ item: "part", session: "no-such-session" }],
  });
  assertEquals(unknown.isError, true);
  assertStringIncludes(unknown.text, "no session no-such-session");

  const cleared = await r.driver.tool(id, "set_status_board", { clear: true });
  assertEquals(cleared.isError, false, cleared.text);
  assertEquals(r.host.sessionOverview(id)!.board, undefined);
  row = r.host.listSessions().find((s) => s.id === id)!;
  assertEquals(row.phase?.board, undefined);
  await r.host.stop();
});
