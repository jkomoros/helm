/**
 * The database as text, for the backup's git history, and back again.
 *
 * Committing `helm.db` itself would store a new copy of the whole file on
 * every backup, miss what is still in the write-ahead log, and stop pushing
 * at GitHub's 100 MB file limit. Text files that each hold a bounded run of
 * rows change only where the log grew.
 *
 * Tables are found by asking the database, not named here, so a table or
 * column added to the store is backed up without a change to this file.
 */

import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

/** Rows per file, and for events, sequence numbers per file. */
const CHUNK = 1000;

const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;

type Row = Record<string, unknown>;

function encodeRow(row: Row): string {
  return JSON.stringify(
    row,
    (_key, value) =>
      value instanceof Uint8Array ? { $blob: value.toBase64() } : value,
  );
}

function decodeValue(value: unknown): SQLInputValue {
  return typeof value === "object" && value !== null
    ? Uint8Array.fromBase64((value as { $blob: string }).$blob)
    : value as SQLInputValue;
}

function tableNames(db: DatabaseSync): string[] {
  return db.prepare(
    `SELECT name FROM sqlite_master
     WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`,
  ).all().map((row) => row.name as string);
}

/** The export's files, as [path relative to the export, contents]. */
function* exportFiles(db: DatabaseSync): Generator<[string, string]> {
  const { user_version } = db.prepare("PRAGMA user_version").get() as Row;
  const schema = db.prepare(
    `SELECT sql FROM sqlite_master
     WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'
     ORDER BY type = 'table' DESC, name`,
  ).all().map((row) => `${row.sql};\n`).join("");
  yield ["schema.sql", `PRAGMA user_version = ${user_version};\n${schema}`];

  for (const table of tableNames(db)) {
    // Events are filed by session and sequence number, so a new event in one
    // session, or a delta removed, leaves every other file alone.
    const isEvents = table === "events";
    // Their bodies are filed by id, which only grows, so a delta's body
    // removed leaves the files after it alone (docs/design/event-bodies.md).
    const isBodies = table === "event_bodies";
    const rows = db.prepare(
      `SELECT * FROM ${quoted(table)}${
        isEvents ? " ORDER BY session_id, seq" : isBodies ? " ORDER BY id" : ""
      }`,
    ).iterate() as Iterable<Row>;
    let path = "";
    let lines: string[] = [];
    let index = 0;
    for (const row of rows) {
      const chunk = Math.floor(
        (isEvents ? row.seq as number : isBodies ? row.id as number : index++) /
          CHUNK,
      );
      const name = `${String(chunk).padStart(6, "0")}.jsonl`;
      const next = isEvents
        ? join(table, encodeURIComponent(row.session_id as string), name)
        : join(table, name);
      if (next !== path) {
        if (lines.length > 0) yield [path, lines.join("")];
        path = next;
        lines = [];
      }
      lines.push(`${encodeRow(row)}\n`);
    }
    if (lines.length > 0) yield [path, lines.join("")];
  }
}

function* filesUnder(dir: string, prefix = ""): Generator<string> {
  for (const entry of Deno.readDirSync(join(dir, prefix))) {
    const path = join(prefix, entry.name);
    if (entry.isDirectory) yield* filesUnder(dir, path);
    else yield path;
  }
}

/**
 * Makes `outDir` hold the database's rows as of one moment. Reads in a single
 * transaction, so it is consistent while helm is writing. Files whose
 * contents would not change are left untouched.
 */
export function exportDatabase(dbPath: string, outDir: string): void {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const current = new Set<string>();
  try {
    db.exec("PRAGMA busy_timeout = 10000; BEGIN");
    for (const [path, contents] of exportFiles(db)) {
      current.add(path);
      const target = join(outDir, path);
      if (existsSync(target) && Deno.readTextFileSync(target) === contents) {
        continue;
      }
      Deno.mkdirSync(dirname(target), { recursive: true });
      Deno.writeTextFileSync(target, contents);
    }
  } finally {
    db.close();
  }
  for (const path of [...filesUnder(outDir)]) {
    if (!current.has(path)) Deno.removeSync(join(outDir, path));
  }
}

/** Builds a new database at `dbPath` from an export. Never overwrites one. */
export function restoreDatabase(exportDir: string, dbPath: string): void {
  if (existsSync(dbPath)) {
    throw new Error(`${dbPath} already exists; move it away first`);
  }
  const schema = Deno.readTextFileSync(join(exportDir, "schema.sql"));
  // Built beside the target and renamed, so a failed restore leaves no
  // half-filled database for helm to open.
  const partial = `${dbPath}.restoring`;
  if (existsSync(partial)) Deno.removeSync(partial);
  const db = new DatabaseSync(partial);
  try {
    db.exec("PRAGMA foreign_keys = OFF; BEGIN");
    db.exec(schema);
    for (const table of tableNames(db)) {
      const dir = join(exportDir, table);
      if (!existsSync(dir)) continue;
      for (const path of [...filesUnder(dir)].sort()) {
        for (const line of Deno.readTextFileSync(join(dir, path)).split("\n")) {
          if (!line) continue;
          const row = JSON.parse(line) as Row;
          const columns = Object.keys(row);
          db.prepare(
            `INSERT INTO ${quoted(table)} (${columns.map(quoted).join(", ")})
             VALUES (${columns.map(() => "?").join(", ")})`,
          ).run(...Object.values(row).map(decodeValue));
        }
      }
    }
    db.exec("COMMIT");
  } finally {
    db.close();
  }
  Deno.renameSync(partial, dbPath);
}
