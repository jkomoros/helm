/**
 * The read side of the bus's delivery ledger: which messages a session's
 * agent has been given, which it is owed, and which reports a wait took that
 * it may never have read. It reads `store.undeliveredBus` and
 * `store.busReceived` and the delivery rows, and writes nothing: what to do
 * about what it finds (giving, envelopes, vets, grace) stays in `Bus`.
 * `docs/design/split-host.md` has why the seam falls here.
 */

import {
  BUS_DELIVERED,
  BUS_RECEIVED,
  type BusPort,
  toolResultIds,
} from "./bus.ts";
import type {
  BusDelivered,
  BusReceived,
  BusVetted,
  EventRecord,
} from "./types.ts";

export class BusLedger {
  #port: Pick<BusPort, "store">;

  constructor(port: Pick<BusPort, "store">) {
    this.#port = port;
  }

  /**
   * Reports a wait took in this process: their result is read in this
   * process's turns. One taken by a process that stopped may never have
   * been read, which `unread` sorts out.
   */
  readonly takenHere = new Set<string>();

  acked(sessionId: string, messageId: string): boolean {
    return !this.#port.store.undeliveredBus(sessionId).some((event) =>
      (event.native as BusReceived).messageId === messageId
    );
  }

  /**
   * Reports a wait took or made in an earlier helm process that the agent
   * may never have read, as the rows to give again, once, as messages. One
   * counts as read only if the provider logged the result of the wait call
   * that took it, matched by its tool-use id; anything else may have been
   * cut off by helm stopping, and a duplicate is better than a loss. Read
   * from the whole log each time it is asked. Takes made in this process
   * are never among them: their result is read in this process's turns.
   */
  unread(sessionId: string): { rows: EventRecord[]; taken: Set<string> } {
    const { store } = this.#port;
    const all = (kinds: string[], after: number) => {
      const found: EventRecord[] = [];
      for (;;) {
        const page = store.eventsOfKinds(sessionId, kinds, after);
        found.push(...page);
        if (page.length < 1000) return found;
        after = page.at(-1)!.seq;
      }
    };
    const delivered = all([BUS_DELIVERED], 0);
    const taken = new Map<string, EventRecord>();
    const again = new Set<string>();
    for (const event of delivered) {
      const native = event.native as BusDelivered;
      if (native.via === "wait") taken.set(native.messageId, event);
      // A plain row after a take: it was given again as a message.
      else if (taken.has(native.messageId)) again.add(native.messageId);
    }
    const pending = [...taken.values()].filter((event) => {
      const native = event.native as BusDelivered;
      return !this.takenHere.has(native.messageId) &&
        !again.has(native.messageId);
    });
    if (pending.length === 0) return { rows: [], taken: new Set(taken.keys()) };
    const answered = new Set(
      all(["tool_result"], Math.min(...pending.map((event) => event.seq)))
        .filter((event) =>
          event.source === "provider" && !event.parentToolUseId
        )
        .flatMap((event) => toolResultIds(event.native)),
    );
    const rows: EventRecord[] = [];
    for (const event of pending) {
      const native = event.native as BusDelivered;
      if (native.call && answered.has(native.call)) continue;
      // A report the wait made was recorded with its take, just before it.
      const row = store.event(sessionId, native.received ?? event.seq - 1);
      if (
        row?.kind === BUS_RECEIVED &&
        (row.native as BusReceived).messageId === native.messageId
      ) rows.push(row);
    }
    return { rows, taken: new Set(taken.keys()) };
  }

  /** The rows to give a session: what it is owed, and any to give again. */
  owed(sessionId: string, again: EventRecord[]): EventRecord[] {
    const { store } = this.#port;
    const owed = store.undeliveredBus(sessionId);
    const session = store.session(sessionId);
    // A report a wait took is given again only if the agent may not have
    // read it, whatever its age; never as an ordinary repeat.
    const unread = this.unread(sessionId);
    const rows = [
      ...again.filter((event) =>
        !unread.taken.has((event.native as BusReceived).messageId)
      ),
      ...unread.rows,
    ];
    // What the user declined to pass on is owed to nobody, and was never
    // given: a restart does not give it "again".
    const declined = (event: EventRecord) =>
      (store.busVetted(sessionId, (event.native as BusReceived).messageId)
        ?.native as BusVetted | undefined)?.allow === false;
    return [
      ...rows.filter((event) =>
        !owed.some((one) => one.seq === event.seq) && !declined(event)
      ),
      ...owed,
    ].filter((event) => {
      // What a session's parent sent it and it had not had when the user
      // took it over is never given: it answers to the user now. The
      // message stays in its log, for the user to read.
      const { type, from, relation, proposal } = event.native as BusReceived;
      return (type !== "spawn" && type !== "message") ||
        // A top-level session's brief is the one it was proposed with.
        (type === "spawn" && proposal?.topLevel === true) ||
        // A peer's message was never its parent's, and is given whoever
        // the session answers to now.
        relation === "peer" ||
        from === session?.parentId ||
        store.session(from)?.parentId === sessionId;
    }).sort((a, b) => a.seq - b.seq);
  }
}
