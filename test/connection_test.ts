/**
 * The page's connection on a flaky network: commands made while the socket
 * is down wait and go out once it is back, and a socket that went silent is
 * found out by a ping and replaced.
 */

import { assertEquals } from "@std/assert";
import type { Receipt } from "../src/host/types.ts";
import {
  ANSWER_MS,
  Connection,
  PROBE_MS,
  UNSENT_MS,
} from "../src/client/connection.ts";
import type { ServerMessage } from "../src/web/protocol.ts";

class FakeSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static all: FakeSocket[] = [];
  readyState = FakeSocket.CONNECTING;
  sent: Record<string, unknown>[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor() {
    FakeSocket.all.push(this);
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.readyState = FakeSocket.CLOSED;
  }
  open() {
    this.readyState = FakeSocket.OPEN;
    this.onopen?.();
  }
  hear(message: ServerMessage) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
  lose() {
    this.readyState = FakeSocket.CLOSED;
    this.onclose?.();
  }
  get commands() {
    return this.sent.filter((m) => m.type === "command");
  }
  /** What was sent beyond the page's "front" notices. */
  get said() {
    return this.sent.filter((m) => m.type !== "front");
  }
  get fronts() {
    return this.sent.filter((m) => m.type === "front").length;
  }
}

/** A clock the test moves by hand, standing in for the page's timers. */
function fakeWorld() {
  let now = 1_000_000;
  let next = 1;
  const timers = new Map<number, { at: number; run: () => void }>();
  const saved = {
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    now: Date.now,
    fetch: globalThis.fetch,
    WebSocket: globalThis.WebSocket,
    addEventListener: globalThis.addEventListener,
  };
  const listeners = new EventTarget();
  const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
  const g = globalThis as Record<string, unknown>;
  g.setTimeout = (run: () => void, ms = 0) => {
    timers.set(next, { at: now + ms, run });
    return next++;
  };
  g.clearTimeout = (id?: number) => {
    if (id !== undefined) timers.delete(id);
  };
  Date.now = () => now;
  g.fetch = () => Promise.resolve(new Response('{"keyOk":true}'));
  g.WebSocket = FakeSocket;
  g.addEventListener = (type: string, fn: EventListener) =>
    listeners.addEventListener(type, fn);
  Object.defineProperty(globalThis, "location", {
    value: { hash: "", protocol: "http:", host: "h", pathname: "/" },
    configurable: true,
  });
  Object.defineProperty(globalThis, "document", {
    value: doc,
    configurable: true,
  });
  FakeSocket.all = [];
  return {
    advance(ms: number) {
      const until = now + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.at <= until)
          .sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].run();
      }
      now = until;
    },
    fire(type: string) {
      listeners.dispatchEvent(new Event(type));
    },
    restore() {
      g.setTimeout = saved.setTimeout;
      g.clearTimeout = saved.clearTimeout;
      Date.now = saved.now;
      g.fetch = saved.fetch;
      g.WebSocket = saved.WebSocket;
      g.addEventListener = saved.addEventListener;
      delete g.location;
      delete g.document;
    },
  };
}

const flush = () => new Promise((resolve) => queueMicrotask(() => resolve(0)));
async function started() {
  const world = fakeWorld();
  const statuses: boolean[] = [];
  const heard: ServerMessage[] = [];
  const connection = new Connection(
    (m) => heard.push(m),
    (up) => statuses.push(up),
  );
  for (let i = 0; i < 5; i++) await flush();
  return { world, connection, statuses, heard };
}
const last = () => FakeSocket.all[FakeSocket.all.length - 1];
const receipt = (commandId: string): ServerMessage => ({
  type: "receipt",
  receipt: {
    commandId,
    sessionId: null,
    status: "succeeded",
    updatedAt: "",
  },
});

Deno.test("a command made while offline waits and goes out on reconnect", async () => {
  const { world, connection } = await started();
  try {
    let answer: Receipt | null = null;
    connection.command({ kind: "interrupt", sessionId: "s" }, "c1")
      .then((r) => answer = r);
    assertEquals(connection.queued, 1);
    world.advance(10_000);
    assertEquals(answer, null);
    last().open();
    assertEquals(last().commands.length, 1);
    assertEquals(connection.queued, 0);
    last().hear(receipt("c1"));
    await flush();
    assertEquals(answer!.status, "succeeded");
  } finally {
    world.restore();
  }
});

Deno.test("a command that cannot be sent in time fails once, saying so", async () => {
  const { world, connection } = await started();
  try {
    let answer: Receipt | null = null;
    connection.command({ kind: "interrupt", sessionId: "s" }, "c1")
      .then((r) => answer = r);
    // The socket keeps failing to open; the clock still runs out.
    for (let t = 0; t < UNSENT_MS; t += 1000) {
      if (last().readyState === FakeSocket.CONNECTING) last().lose();
      world.advance(1000);
    }
    world.advance(1000);
    await flush();
    assertEquals(answer!.status, "failed");
    assertEquals(answer!.error?.code, "disconnected");
    assertEquals(connection.waiting, false);
  } finally {
    world.restore();
  }
});

Deno.test("a command is sent again under its id after the socket drops", async () => {
  const { world, connection } = await started();
  try {
    last().open();
    connection.command({ kind: "interrupt", sessionId: "s" }, "c1");
    const first = last();
    first.lose();
    world.advance(0);
    const second = last();
    assertEquals(second === first, false);
    second.open();
    assertEquals(
      second.commands.map((m) => (m.command as { id: string }).id),
      ["c1"],
    );
  } finally {
    world.restore();
  }
});

Deno.test("an unanswered command pings, and a dead socket is replaced by one that opens", async () => {
  const { world, connection, statuses } = await started();
  try {
    last().open();
    connection.command({ kind: "interrupt", sessionId: "s" }, "c1");
    const zombie = last();
    world.advance(ANSWER_MS);
    assertEquals(zombie.sent.at(-1), { type: "ping" });
    world.advance(PROBE_MS);
    // Silent, but not given up yet: a second socket is tried beside it.
    assertEquals(statuses.at(-1), true);
    const fresh = last();
    assertEquals(fresh === zombie, false);
    fresh.open();
    // helm took the new one: the old was dead.
    assertEquals(zombie.readyState, FakeSocket.CLOSED);
    assertEquals(statuses.slice(-2), [false, true]);
    assertEquals(fresh.commands.length, 1);
    // The old socket is no longer heard.
    zombie.hear({ type: "pong" });
    assertEquals(statuses.at(-1), true);
    assertEquals(last(), fresh);
  } finally {
    world.restore();
  }
});

Deno.test("a helm that is only slow keeps its socket: the page is never shown as cut off", async () => {
  const { world, connection, statuses } = await started();
  try {
    last().open();
    const socket = last();
    const sent = connection.command(
      { kind: "interrupt", sessionId: "s" },
      "c1",
    );
    world.advance(ANSWER_MS + PROBE_MS);
    const trial = last();
    assertEquals(trial === socket, false);
    const before = statuses.length;
    // helm answers at last, on the socket it had all along.
    socket.hear({ type: "pong" });
    assertEquals(trial.readyState, FakeSocket.CLOSED);
    socket.hear({
      type: "receipt",
      receipt: {
        commandId: "c1",
        sessionId: "s",
        status: "succeeded",
        updatedAt: "",
      } as Receipt,
    });
    assertEquals((await sent).status, "succeeded");
    world.advance(PROBE_MS * 3);
    // No drop, no second sending, and the trial opening late changes nothing.
    trial.open();
    assertEquals(statuses.length, before);
    assertEquals(socket.commands.length, 1);
    assertEquals(trial.commands.length, 0);
    assertEquals(FakeSocket.all.length, 2);
  } finally {
    world.restore();
  }
});

Deno.test("when neither the silent socket nor a new one answers, the page reconnects", async () => {
  const { world, connection, statuses } = await started();
  try {
    last().open();
    const socket = last();
    connection.command({ kind: "interrupt", sessionId: "s" }, "c1");
    world.advance(ANSWER_MS + PROBE_MS);
    const trial = last();
    assertEquals(statuses.at(-1), true);
    world.advance(PROBE_MS);
    assertEquals(statuses.at(-1), false);
    assertEquals(socket.readyState, FakeSocket.CLOSED);
    assertEquals(trial.readyState, FakeSocket.CLOSED);
    world.advance(0);
    const fresh = last();
    assertEquals(fresh === trial, false);
    fresh.open();
    assertEquals(statuses.at(-1), true);
    assertEquals(fresh.commands.length, 1);
  } finally {
    world.restore();
  }
});

Deno.test("a pong, or an older helm's refusal of a ping, keeps the socket", async () => {
  for (
    const answer of [
      { type: "pong" },
      { type: "error", message: "unknown message type" },
    ] as ServerMessage[]
  ) {
    const { world, heard } = await started();
    try {
      last().open();
      const socket = last();
      world.fire("focus");
      assertEquals(socket.sent.at(-1), { type: "ping" });
      socket.hear(answer);
      world.advance(PROBE_MS * 2);
      assertEquals(last(), socket);
      assertEquals(heard, []);
    } finally {
      world.restore();
    }
  }
});

Deno.test("coming back online reconnects at once, not at the next retry", async () => {
  const { world } = await started();
  try {
    last().lose();
    world.advance(0);
    last().lose();
    world.advance(0);
    const count = FakeSocket.all.length;
    world.fire("online");
    assertEquals(FakeSocket.all.length, count + 1);
  } finally {
    world.restore();
  }
});

Deno.test("a press that is a message waits for the socket, the latest of its type", async () => {
  const { world, connection } = await started();
  try {
    connection.sendSoon({
      type: "approve-update",
      commit: "abc",
      approved: true,
    });
    connection.sendSoon({
      type: "approve-update",
      commit: "abc",
      approved: false,
    });
    assertEquals(connection.queued, 1);
    world.advance(1000);
    last().open();
    assertEquals(last().said, [{
      type: "approve-update",
      commit: "abc",
      approved: false,
    }]);
  } finally {
    world.restore();
  }
});

Deno.test("a press that waited too long is not sent", async () => {
  const { world, connection } = await started();
  try {
    connection.sendSoon({ type: "fix-update", commit: "abc" });
    world.advance(UNSENT_MS + 1);
    assertEquals(connection.queued, 0);
    last().open();
    assertEquals(last().said, []);
  } finally {
    world.restore();
  }
});

Deno.test("a page at the front tells helm, at most every 15 s", async () => {
  const { world } = await started();
  try {
    const socket = last();
    socket.open();
    assertEquals(socket.fronts, 1);
    const focus = () => {
      world.fire("focus");
      // The ping a wake sends, answered, so the socket stays.
      socket.hear({ type: "pong" });
    };
    focus();
    assertEquals(socket.fronts, 1);
    world.advance(15_000);
    focus();
    assertEquals(socket.fronts, 2);
    // A page in the background says nothing.
    world.advance(15_000);
    (document as { visibilityState: string }).visibilityState = "hidden";
    world.fire("pageshow");
    assertEquals(socket.fronts, 2);
  } finally {
    world.restore();
  }
});
