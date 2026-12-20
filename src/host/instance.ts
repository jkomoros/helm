/**
 * This helm's name, mark and colour (`src/shared/instance.ts`): the config's,
 * unless the user set them from the page. What the page set is kept in the
 * database, one row, and wins over the config whole; setting all three empty
 * removes the row, so the config's show again.
 */

import type { DatabaseSync } from "node:sqlite";
import {
  hasIdentity,
  type InstanceIdentity,
  instanceIdentity,
} from "../shared/instance.ts";

const SCHEMA = `CREATE TABLE IF NOT EXISTS instance_identity (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  name TEXT,
  mark TEXT,
  color TEXT
)`;

export class Instance {
  readonly #db: DatabaseSync;
  readonly #config: InstanceIdentity;

  constructor(db: DatabaseSync, config: InstanceIdentity = {}) {
    this.#db = db;
    this.#config = config;
    db.exec(SCHEMA);
  }

  /** What the page shows now. */
  identity(): InstanceIdentity {
    const row = this.#db.prepare(
      "SELECT name, mark, color FROM instance_identity WHERE id = 1",
    ).get() as
      | { name: string | null; mark: string | null; color: string | null }
      | undefined;
    if (!row) return this.#config;
    try {
      return instanceIdentity(row);
    } catch {
      // A row no longer valid under today's rules: the config's instead.
      return this.#config;
    }
  }

  /** Whether the page has set it over the config. */
  overridden(): boolean {
    return this.#db.prepare(
      "SELECT 1 FROM instance_identity WHERE id = 1",
    ).get() !== undefined;
  }

  /** Sets it from the page; all empty goes back to the config's. Throws if invalid. */
  set(raw: InstanceIdentity): InstanceIdentity {
    const identity = instanceIdentity(raw);
    if (!hasIdentity(identity)) {
      this.#db.prepare("DELETE FROM instance_identity WHERE id = 1").run();
    } else {
      this.#db.prepare(
        `INSERT INTO instance_identity (id, name, mark, color)
         VALUES (1, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET
           name = excluded.name, mark = excluded.mark, color = excluded.color`,
      ).run(
        identity.name ?? null,
        identity.mark ?? null,
        identity.color ?? null,
      );
    }
    return this.identity();
  }
}
