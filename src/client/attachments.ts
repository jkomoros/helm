/**
 * The files attached to feedback, or to a session's message, that has not
 * been sent yet. Like a draft (`drafts.ts`) they outlive a reload of the
 * page, but in IndexedDB: session storage is too small for a screenshot.
 * Each composer has its own, as each has its own draft: the feedback panel's
 * is the tab's, and each session's is the tab's under the session's draft key.
 */

import { MAX_ATTACHED_BYTES, MAX_ATTACHED_FILES } from "../web/protocol.ts";

export interface Attachment {
  name: string;
  size: number;
  /** `data:<type>;base64,<data>`: both the preview and what is sent. */
  url: string;
}

interface Saved {
  files: Attachment[];
  savedAt: number;
}

const DATABASE = "helm";
const STORE = "attachments";
const TAB_KEY = "helm.tab";
/** Files left behind by a tab that was closed are dropped after this long. */
const KEEP_MS = 7 * 24 * 60 * 60 * 1000;

/** Why the files cannot be added to those already attached, if they cannot. */
export function refusal(
  attached: { size: number }[],
  added: { size: number }[],
): string | null {
  const all = [...attached, ...added];
  if (all.length > MAX_ATTACHED_FILES) {
    return `Attach at most ${MAX_ATTACHED_FILES} files.`;
  }
  if (all.reduce((sum, file) => sum + file.size, 0) > MAX_ATTACHED_BYTES) {
    return `Attached files can total at most ${
      MAX_ATTACHED_BYTES / 1024 / 1024
    } MB.`;
  }
  return null;
}

/** Where a tab keeps the files of one composer: `scope` is its draft key. */
export function storeKey(tab: string, scope?: string): string {
  return scope ? `${tab}:${scope}` : tab;
}

/** The files of `current`, then those of `restored` not among them. */
export function withRestoredFiles(
  current: Attachment[],
  restored: Attachment[],
): Attachment[] {
  return [
    ...current,
    ...restored.filter((file) =>
      !current.some((other) =>
        other.name === file.name && other.url === file.url
      )
    ),
  ];
}

/** The base64 part of a data URL. An empty file's URL may have none. */
export function base64Of(url: string): string {
  const marker = ";base64,";
  const at = url.indexOf(marker);
  return at < 0 ? "" : url.slice(at + marker.length);
}

/**
 * The files in a paste or a drop. Text copied from a document can bring a
 * picture of itself along; that paste is meant as text.
 */
export function filesIn(data: DataTransfer | null): File[] {
  if (!data) return [];
  if (data.types.includes("text/html") && data.types.includes("text/plain")) {
    return [];
  }
  return [...data.files];
}

export function settled<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function openStore(
  mode: IDBTransactionMode,
): Promise<IDBObjectStore> {
  const opening = indexedDB.open(DATABASE, 1);
  opening.onupgradeneeded = () => opening.result.createObjectStore(STORE);
  const database = await settled(opening);
  return database.transaction(STORE, mode).objectStore(STORE);
}

function readUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export class Attachments {
  files: Attachment[] = [];
  /** This tab's own key, which outlives a reload of its page. */
  readonly tab: string;
  /** What they are stored under. */
  readonly #key: string;
  #changed: () => void;
  #work: Promise<unknown>;

  /** `scope` names the composer, as its draft does; none is feedback's. */
  constructor(storage: Storage | null, changed: () => void, scope?: string) {
    this.#changed = changed;
    this.tab = storage?.getItem(TAB_KEY) ?? crypto.randomUUID();
    try {
      storage?.setItem(TAB_KEY, this.tab);
    } catch {
      // Without it the files last as long as the page does.
    }
    this.#key = storeKey(this.tab, scope);
    this.#work = this.#restore();
  }

  /** Resolves once every file added so far has been read. */
  async ready(): Promise<void> {
    await this.#work;
  }

  /** Attaches files. Resolves with why they were refused, if they were. */
  add(files: File[]): Promise<string | null> {
    const added = this.#work.then(async () => {
      const refused = refusal(this.files, files);
      if (refused) return refused;
      try {
        const read = await Promise.all(
          files.map(async (file) => ({
            name: file.name || "file",
            size: file.size,
            url: await readUrl(file),
          })),
        );
        this.#set([...this.files, ...read]);
        return null;
      } catch {
        // A dropped folder arrives as a file that cannot be read.
        return "That could not be read as a file.";
      }
    });
    this.#work = added;
    return added;
  }

  /** Attaches again files that were taken to be sent and came back. */
  async restore(files: Attachment[]): Promise<void> {
    await this.#work;
    this.#set(withRestoredFiles(this.files, files));
  }

  /**
   * Takes the files to be sent. They leave the composer at once, but stay
   * stored until `sent`, so a page reloaded before helm answers still has
   * them, as a draft keeps its text until then.
   */
  async take(): Promise<Attachment[]> {
    await this.#work;
    const files = this.files;
    if (files.length === 0) return files;
    this.files = [];
    this.#changed();
    return files;
  }

  /** The files taken went: what is stored is what is attached now. */
  sent(): void {
    this.#save(this.files).catch(() => {});
  }

  remove(file: Attachment): void {
    this.#set(this.files.filter((other) => other !== file));
  }

  clear(): void {
    this.#set([]);
  }

  #set(files: Attachment[]): void {
    this.files = files;
    this.#changed();
    this.#save(files).catch(() => {
      // The page still works from memory.
    });
  }

  async #save(files: Attachment[]): Promise<void> {
    const store = await openStore("readwrite");
    const saved: Saved = { files, savedAt: Date.now() };
    if (files.length > 0) await settled(store.put(saved, this.#key));
    else await settled(store.delete(this.#key));
  }

  async #restore(): Promise<void> {
    try {
      const store = await openStore("readwrite");
      const cursors = store.openCursor();
      const saved = await new Promise<Saved | undefined>((resolve, reject) => {
        let mine: Saved | undefined;
        cursors.onerror = () => reject(cursors.error);
        cursors.onsuccess = () => {
          const cursor = cursors.result;
          if (!cursor) return resolve(mine);
          const value = cursor.value as Saved;
          if (cursor.key === this.#key) mine = value;
          else if (Date.now() - value.savedAt > KEEP_MS) cursor.delete();
          cursor.continue();
        };
      });
      if (!saved) return;
      this.files = saved.files;
      this.#changed();
    } catch {
      // Unreadable files are no files.
    }
  }
}
