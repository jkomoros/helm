/**
 * What the human has entered and not yet sent, kept across a reload of the
 * page. helm reloads its pages when it updates, so anything held only in an
 * input would be lost at a moment nobody chose.
 *
 * A field takes part by naming itself with `data-draft`. Each keystroke is
 * written as it happens, so there is no "save before reload" to miss. The
 * store is the tab's own: two tabs open on one session do not overwrite each
 * other.
 */

const STORE = "helm.drafts";

export type DraftValue = string | boolean;

type Storage = Pick<globalThis.Storage, "getItem" | "setItem">;

/** The part of an input, textarea or select that a draft touches. */
export interface DraftField {
  type?: string;
  value: string;
  checked?: boolean;
  dataset: { draft?: string };
}

function isToggle(field: DraftField): boolean {
  return field.type === "checkbox" || field.type === "radio";
}

export class Drafts {
  #storage: Storage | null;
  #values = new Map<string, DraftValue>();
  /** The draft each field was last filled from. */
  #filled = new WeakMap<DraftField, string>();

  constructor(storage: Storage | null) {
    this.#storage = storage;
    try {
      const saved = JSON.parse(storage?.getItem(STORE) ?? "{}");
      for (const [key, value] of Object.entries(saved)) {
        if (typeof value === "string" || typeof value === "boolean") {
          this.#values.set(key, value);
        }
      }
    } catch {
      // Unreadable drafts are no drafts.
    }
  }

  get(key: string): DraftValue | undefined {
    return this.#values.get(key);
  }

  set(key: string, value: DraftValue): void {
    this.#values.set(key, value);
    this.#write();
  }

  /** Forgets the draft of `key` alone. */
  delete(key: string): void {
    if (this.#values.delete(key)) this.#write();
  }

  /** Forgets every draft whose key starts with `prefix`. */
  clear(prefix: string): void {
    for (const key of [...this.#values.keys()]) {
      if (key.startsWith(prefix)) this.#values.delete(key);
    }
    this.#write();
  }

  /** Records what a field holds now. `group` is its radio group, if any. */
  record(field: DraftField, group: Iterable<DraftField> = []): void {
    // Choosing one radio button clears the others without an event of theirs.
    for (const each of [field, ...group]) {
      const key = each.dataset.draft;
      if (!key) continue;
      this.#filled.set(each, key);
      this.#values.set(
        key,
        isToggle(each) ? each.checked === true : each.value,
      );
    }
    this.#write();
  }

  /**
   * Fills a field from its draft if it is new or now stands for something
   * else. A field reused for something else never keeps the old text.
   * Returns whether the field was changed.
   */
  fill(field: DraftField): boolean {
    const key = field.dataset.draft;
    const before = this.#filled.get(field);
    if (!key || before === key) return false;
    this.#filled.set(field, key);
    const value = this.#values.get(key);
    if (value === undefined && before === undefined) return false;
    if (isToggle(field)) field.checked = value === true;
    else field.value = typeof value === "string" ? value : "";
    return true;
  }

  #write(): void {
    try {
      this.#storage?.setItem(
        STORE,
        JSON.stringify(Object.fromEntries(this.#values)),
      );
    } catch {
      // Storage is full or unavailable. The page still works from memory.
    }
  }
}
