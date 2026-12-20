import { assert, assertEquals, assertRejects, assertThrows } from "@std/assert";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { backUp, commitMessage, EXPORT_DIR } from "../src/backup/backup.ts";
import { exportDatabase, restoreDatabase } from "../src/backup/export.ts";
import { resolveConfig } from "../src/config.ts";
import { Store } from "../src/host/store.ts";

function git(cwd: string, ...args: string[]): string {
  const { success, stdout, stderr } = new Deno.Command("git", {
    args,
    cwd,
  }).outputSync();
  assert(success, new TextDecoder().decode(stderr));
  return new TextDecoder().decode(stdout).trim();
}

/**
 * After a commit, and after a push it receives, git starts `git maintenance
 * run --auto --detach` in the background. Left on, it can still be writing
 * into a test's directory while the test removes it.
 */
const NO_MAINTENANCE = [
  ["maintenance.auto", "false"],
  ["gc.auto", "0"],
];

function quiet(repo: string) {
  for (const [key, value] of NO_MAINTENANCE) {
    git(repo, "config", key, value);
  }
}

/** A data directory with a live store in it, and an empty remote. */
function rig() {
  const root = Deno.makeTempDirSync({ prefix: "helm-backup-" });
  const remote = join(root, "remote.git");
  git(root, "init", "--quiet", "--bare", "-b", "main", remote);
  quiet(remote);
  // Inside another repository, as `data/` is inside helm's checkout.
  const outer = join(root, "checkout");
  const dataDir = join(outer, "data");
  Deno.mkdirSync(dataDir, { recursive: true });
  git(outer, "init", "--quiet");
  // The backup's own repository, made here only to quiet it; a backup
  // otherwise makes it the same way.
  git(dataDir, "init", "--quiet", "-b", "main");
  quiet(dataDir);
  Deno.writeTextFileSync(join(dataDir, "local-key"), "secret");
  Deno.writeTextFileSync(
    join(dataDir, "tokens.json"),
    '{"version":1,"tokens":[]}',
  );
  Deno.writeTextFileSync(join(dataDir, "keeper-v1.key"), "secret");
  Deno.writeTextFileSync(join(dataDir, "keeper-v1.port"), "1234");
  Deno.writeTextFileSync(join(dataDir, "tools.port"), "1234");
  Deno.writeTextFileSync(join(dataDir, "helm.log"), "log");
  Deno.writeTextFileSync(join(dataDir, "helm-before-x.db"), "copy");
  const store = new Store(join(dataDir, "helm.db"));
  const append = (sessionId: string, text: string) =>
    store.appendEvent(sessionId, {
      source: "provider",
      kind: "assistant",
      role: "assistant",
      text,
      toolName: null,
      toolUseId: null,
      parentToolUseId: null,
      native: { text },
    });
  for (const id of ["a", "b"]) {
    store.createSession({
      id,
      provider: "claude",
      title: `Session ${id} “quoted”\nsecond line`,
      cwd: "/tmp",
      repoRoot: "/tmp",
      profile: "~/.claude",
      mode: "auto",
      sandbox: true,
      sandboxWritePaths: [],
    });
    append(id, "hello");
  }
  return {
    root,
    remote,
    outer,
    dataDir,
    store,
    append,
    files: () =>
      git(remote, "ls-tree", "-r", "--name-only", "main").split("\n"),
    commits: () => Number(git(remote, "rev-list", "--count", "main")),
    [Symbol.dispose]() {
      store.close();
      Deno.removeSync(root, { recursive: true });
    },
  };
}

function allRows(path: string) {
  const db = new DatabaseSync(path, { readOnly: true });
  const tables = db.prepare(
    // SQLite's own statistics are not data: a restored file makes its own.
    "SELECT name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name",
  ).all();
  const rows = tables.filter((t) => String(t.sql).startsWith("CREATE TABLE"))
    .map((t) => [t.name, db.prepare(`SELECT * FROM "${t.name}"`).all()]);
  db.close();
  return { tables, rows };
}

Deno.test("a backup pushes the data, without the key, database or logs", async () => {
  using r = rig();
  Deno.mkdirSync(join(r.dataDir, "notes"));
  Deno.writeTextFileSync(join(r.dataDir, "notes/a.txt"), "a");
  const result = await backUp(r);
  assert(result?.committed && result.pushed);
  assertEquals(r.files(), [
    ".gitattributes",
    ".gitignore",
    "db/event_bodies/000000.jsonl",
    "db/events/a/000000.jsonl",
    "db/events/b/000000.jsonl",
    "db/schema.sql",
    "db/sessions/000000.jsonl",
    "notes/a.txt",
  ]);
  // The enclosing repository is untouched.
  assertEquals(git(r.outer, "diff", "--cached", "--name-only"), "");
});

Deno.test("an edited .gitignore cannot let the key in", async () => {
  using r = rig();
  Deno.writeTextFileSync(join(r.dataDir, ".gitignore"), "!local-key\n");
  await backUp(r);
  assert(!r.files().includes("local-key"));
  // Nor the keeper's key and ports (docs/keeper.md).
  for (const file of ["keeper-v1.key", "keeper-v1.port", "tools.port"]) {
    assert(!r.files().includes(file), file);
  }
});

Deno.test("a backup with nothing new commits and pushes nothing", async () => {
  using r = rig();
  await backUp(r);
  assertEquals(await backUp(r), {
    committed: null,
    pushed: false,
    tooLarge: [],
    needLfs: [],
  });
  assertEquals(r.commits(), 1);
});

Deno.test("a new event changes only its own session's newest file, and the newest bodies", async () => {
  using r = rig();
  for (let i = 0; i < 1500; i++) r.append("a", `${i}`);
  await backUp(r);
  r.append("a", "new");
  await backUp(r);
  assertEquals(
    git(r.remote, "diff", "--name-only", "main~1", "main").split("\n"),
    [
      "db/event_bodies/000001.jsonl",
      "db/events/a/000001.jsonl",
      "db/sessions/000000.jsonl",
    ],
  );
});

Deno.test("a push that failed is made up by the next backup", async () => {
  using r = rig();
  await assertRejects(
    () => backUp({ ...r, remote: join(r.root, "missing.git") }),
    Error,
    "git push failed",
  );
  const result = await backUp(r);
  assertEquals([result?.committed, result?.pushed], [null, true]);
  assertEquals(r.commits(), 1);
});

Deno.test("history on the remote is never overwritten", async () => {
  using r = rig();
  await backUp(r);
  const other = join(r.root, "other");
  git(r.root, "clone", "--quiet", r.remote, other);
  quiet(other);
  git(other, "commit", "--quiet", "--allow-empty", "-m", "elsewhere");
  git(other, "push", "--quiet");
  r.append("a", "new");
  await assertRejects(() => backUp(r), Error, "git push failed");
  assertEquals(git(r.remote, "log", "-1", "--format=%s", "main"), "elsewhere");
});

Deno.test("a file too large to push is left out and named", async () => {
  using r = rig();
  Deno.writeTextFileSync(join(r.dataDir, "big.bin"), "x".repeat(20_000));
  const result = await backUp({ ...r, maxFileBytes: 10_000 });
  assertEquals(result?.tooLarge, ["big.bin"]);
  assert(result?.pushed);
  assert(!r.files().includes("big.bin"));
});

function attach(dataDir: string, name: string, data: string) {
  const dir = join(dataDir, "attachments", "u1");
  Deno.mkdirSync(dir, { recursive: true });
  Deno.writeTextFileSync(join(dir, name), data);
}

Deno.test("without git-lfs, attachments are left out and named", async () => {
  using r = rig();
  attach(r.dataDir, "1-image.png", "png");
  const result = await backUp({ ...r, lfs: false });
  assertEquals(result?.needLfs, ["attachments/u1/1-image.png"]);
  assert(result?.committed && result.pushed);
  assert(!r.files().some((f) => f.startsWith("attachments/")));
  assert(r.files().includes(".gitattributes"));
  // They are still named until a backup can take them.
  assertEquals((await backUp({ ...r, lfs: false }))?.needLfs, [
    "attachments/u1/1-image.png",
  ]);
});

const hasLfs = new Deno.Command("git", { args: ["lfs", "version"] })
  .outputSync().success;

Deno.test({
  name: hasLfs
    ? "with git-lfs, attachments go to LFS"
    : "with git-lfs, attachments go to LFS (skipped: git-lfs not installed)",
  ignore: !hasLfs,
  async fn() {
    using r = rig();
    attach(r.dataDir, "1-image.png", "png bytes");
    attach(r.dataDir, "2-big.png", "x".repeat(20_000));
    const result = await backUp({ ...r, maxLfsFileBytes: 10_000 });
    assertEquals(result?.needLfs, []);
    assertEquals(result?.tooLarge, ["attachments/u1/2-big.png"]);
    assert(r.files().includes("attachments/u1/1-image.png"));
    assert(!r.files().includes("attachments/u1/2-big.png"));
    // The remote holds a pointer; the clone gets the file back.
    const pointer = git(r.remote, "show", "main:attachments/u1/1-image.png");
    assert(pointer.startsWith("version https://git-lfs"));
    const clone = join(r.root, "clone");
    git(r.root, "clone", "--quiet", r.remote, clone);
    git(clone, "lfs", "install", "--local");
    git(clone, "lfs", "pull");
    assertEquals(
      Deno.readTextFileSync(join(clone, "attachments/u1/1-image.png")),
      "png bytes",
    );
  },
});

Deno.test("a second backup of the same directory stands aside", async () => {
  using r = rig();
  await backUp(r);
  using lock = Deno.openSync(join(r.dataDir, ".git/helm-backup.lock"), {
    write: true,
  });
  lock.lockSync(true);
  assertEquals(await backUp(r), null);
});

Deno.test("a lock left by a killed git does not stop backups for good", async () => {
  using r = rig();
  await backUp(r);
  r.append("a", "new");
  const indexLock = join(r.dataDir, ".git/index.lock");
  Deno.writeTextFileSync(indexLock, "");
  await assertRejects(() => backUp(r));
  const old = new Date(Date.now() - 60 * 60 * 1000);
  Deno.utimeSync(indexLock, old, old);
  assert((await backUp(r))?.committed);
});

Deno.test("a clone of the backup restores the same database", async () => {
  using r = rig();
  for (let i = 0; i < 1500; i++) r.append("a", `${i} é 🙂  `);
  await backUp(r);
  const clone = join(r.root, "clone");
  git(r.root, "clone", "--quiet", r.remote, clone);
  const restored = join(clone, "helm.db");
  restoreDatabase(join(clone, EXPORT_DIR), restored);
  assertEquals(allRows(restored), allRows(join(r.dataDir, "helm.db")));
  const store = new Store(restored);
  assertEquals(
    store.appendEvent("a", {
      source: "provider",
      kind: "note",
      role: "system",
      text: null,
      toolName: null,
      toolUseId: null,
      parentToolUseId: null,
      native: null,
    }).seq,
    1502,
  );
  store.close();
  assertThrows(
    () => restoreDatabase(join(clone, EXPORT_DIR), restored),
    Error,
    "already exists",
  );
});

Deno.test("the export covers tables and types the store does not use yet", () => {
  const dir = Deno.makeTempDirSync({ prefix: "helm-export-" });
  const path = join(dir, "x.db");
  const db = new DatabaseSync(path);
  db.exec(`CREATE TABLE "odd ""name" (k TEXT, b BLOB, r REAL, n INTEGER);
    INSERT INTO "odd ""name" VALUES ('x', x'00ff10', 1.5, NULL);
    CREATE TABLE gone (k TEXT); INSERT INTO gone VALUES ('x');`);
  const out = join(dir, "out");
  exportDatabase(path, out);
  db.exec("DROP TABLE gone; PRAGMA user_version = 7");
  db.close();
  exportDatabase(path, out);
  assert(!existsSync(join(out, "gone/000000.jsonl")));
  const copy = join(dir, "copy.db");
  restoreDatabase(out, copy);
  const restored = new DatabaseSync(copy);
  const row = restored.prepare(`SELECT * FROM "odd ""name"`).get()!;
  assertEquals({ ...row }, {
    k: "x",
    b: new Uint8Array([0, 255, 16]),
    r: 1.5,
    n: null,
  });
  assertEquals(
    restored.prepare("PRAGMA user_version").get()!.user_version,
    7,
  );
  restored.close();
  Deno.removeSync(dir, { recursive: true });
});

Deno.test("backups are off unless a remote is configured", () => {
  const base = { profiles: ["~/.claude"] };
  assertEquals(resolveConfig(base, "/x").backupRemote, null);
  const on = resolveConfig({ ...base, backupRemote: "r" }, "/x");
  assertEquals([on.backupRemote, on.backupIntervalMinutes], ["r", 5]);
});

Deno.test("the commit message counts files by top-level directory", () => {
  assertEquals(
    commitMessage(["db/a", "notes/x/y", "db/b"]),
    "Backup: db (2 files), notes (1 file)",
  );
});
