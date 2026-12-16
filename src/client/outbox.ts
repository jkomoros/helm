/**
 * Feedback sent and not yet answered. Sending empties the Feedback panel at
 * once, so until helm says what became of a sending, this is the only copy
 * of it: a failure puts it back in the panel, and a page reloaded meanwhile
 * sends it again under the same id, which helm answers with what became of
 * the first sending instead of running it twice.
 *
 * It is kept in IndexedDB beside the attachments (`attachments.ts`), whose
 * files it may hold.
 */

import { type Attachment, openStore, settled } from "./attachments.ts";

export interface Outgoing {
  /** The feedback command's id. */
  id: string;
  text: string;
  page: string;
  files: Attachment[];
  savedAt: number;
  /** The set-aside claim this passes on to be built, when it is for one. */
  claimId?: string;
}

/**
 * A draft with text that was taken to be sent put back into it. What was
 * typed since is kept, and the text comes back after it.
 */
export function withRestoredText(current: string, restored: string): string {
  if (!restored.trim() || current.includes(restored)) return current;
  if (!current.trim()) return restored;
  return `${current.trimEnd()}\n\n${restored}`;
}

export class Outbox {
  #prefix: string;

  constructor(tab: string) {
    this.#prefix = `outbox:${tab}:`;
  }

  async put(item: Outgoing): Promise<void> {
    const store = await openStore("readwrite");
    await settled(store.put(item, this.#prefix + item.id));
  }

  async remove(id: string): Promise<void> {
    const store = await openStore("readwrite");
    await settled(store.delete(this.#prefix + id));
  }

  /** This tab's sendings, oldest first. */
  async list(): Promise<Outgoing[]> {
    const store = await openStore("readonly");
    const items = await settled(
      store.getAll(IDBKeyRange.bound(this.#prefix, `${this.#prefix}￿`)),
    ) as Outgoing[];
    return items.sort((a, b) => a.savedAt - b.savedAt);
  }
}
