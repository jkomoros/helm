/**
 * Backs the data directory up to a private git repository of its own.
 *
 * The directory itself is the repository: each backup
 * commits whatever changed and pushes it. The database goes in as text
 * (`export.ts`). This install's local key never goes in.
 */

import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";
import { exportDatabase } from "./export.ts";

/** Where the database's text form lives in the data directory. */
export const EXPORT_DIR = "db";

/** Kept in Git LFS, so screenshots do not bloat the history. */
export const LFS_DIR = "attachments";

/** GitHub refuses a push holding a file over 100 MB, and every push after. */
const MAX_FILE_BYTES = 95 * 1024 * 1024;

/** GitHub's LFS refuses a file over 2 GB on its smallest plans. */
const MAX_LFS_FILE_BYTES = 2 * 1024 * 1024 * 1024;

/**
 * Where git-lfs is usually installed, searched after PATH: a PATH made for
 * launchd or a bare shell may leave Homebrew out.
 */
const EXTRA_PATH = ["/opt/homebrew/bin", "/usr/local/bin"];

/** A git lock file this old was left by a git that was killed. */
const STALE_LOCK_MS = 10 * 60 * 1000;

const GIT_TIMEOUT_MS = 5 * 60 * 1000;

// Rewritten on every backup: an edit must not be able to let the key in.
const IGNORES = `# Written by helm's backup; edits are overwritten.
# The key that lets a local page drive helm. A new one is made on first start.
/local-key
# Scoped API tokens for /api/v1 clients; local to this install.
/tokens.json
# The keeper's key and port, and helm's tool socket's port (docs/keeper.md):
# made again as needed, and the key must not leave this Mac.
/keeper-v*
/tools.port
# Backed up as text in ${EXPORT_DIR}/. \`deno task restore\` rebuilds it.
# Copies of it set aside by hand (helm-before-x.db) stay local.
/helm*.db*
# Kept versions of what agents showed (docs/artifacts.md): bytes that may run
# to gigabytes, local to this Mac.
/artifacts/
*.log
.DS_Store
`;

// Rewritten on every backup, like the ignores.
const ATTRIBUTES = `# Written by helm's backup; edits are overwritten.
# Attachments go to Git LFS. Restoring them needs git-lfs installed.
/${LFS_DIR}/** filter=lfs diff=lfs merge=lfs -text
`;

export interface BackupOptions {
  dataDir: string;
  remote: string;
  maxFileBytes?: number;
  maxLfsFileBytes?: number;
  /** Whether git-lfs is there; found out when not given. */
  lfs?: boolean;
}

export interface BackupResult {
  /** The new commit's message, or null when nothing had changed. */
  committed: string | null;
  pushed: boolean;
  /** Files left out for being too large to push. */
  tooLarge: string[];
  /**
   * Attachments left out because git-lfs is not installed. The first backup
   * after it is takes them.
   */
  needLfs: string[];
}

/** `Backup: claims-seed (3 files), db (2 files)`, one count per top folder. */
export function commitMessage(paths: string[]): string {
  const counts = new Map<string, number>();
  for (const path of paths) {
    const top = path.split("/")[0];
    counts.set(top, (counts.get(top) ?? 0) + 1);
  }
  const parts = [...counts].sort(([a], [b]) => a < b ? -1 : 1)
    .map(([top, n]) => `${top} (${n} file${n === 1 ? "" : "s"})`);
  return `Backup: ${parts.join(", ")}`;
}

/** Returns null when another backup of the same directory is running. */
export async function backUp(
  {
    dataDir,
    remote,
    maxFileBytes = MAX_FILE_BYTES,
    maxLfsFileBytes = MAX_LFS_FILE_BYTES,
    lfs,
  }: BackupOptions,
): Promise<BackupResult | null> {
  const gitDir = join(dataDir, ".git");
  const path = [Deno.env.get("PATH"), ...EXTRA_PATH].filter(Boolean)
    .join(delimiter);

  async function tryGit(...args: string[]) {
    // The repository is always named outright. The data directory usually
    // sits inside helm's own checkout, which git would otherwise find.
    const { success, stdout, stderr } = await new Deno.Command("git", {
      args: ["--git-dir", gitDir, "--work-tree", dataDir, ...args],
      cwd: dataDir,
      env: { GIT_TERMINAL_PROMPT: "0", PATH: path },
      stdin: "null",
      signal: AbortSignal.timeout(GIT_TIMEOUT_MS),
    }).output();
    const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
    return { success, out: decode(stdout), err: decode(stderr).trim() };
  }
  async function git(...args: string[]): Promise<string> {
    const { success, out, err } = await tryGit(...args);
    if (!success) throw new Error(`git ${args[0]} failed: ${err || out}`);
    return out;
  }
  const stagedPaths = async (...filter: string[]) =>
    (await git("diff", "--cached", "--name-only", "-z", ...filter))
      .split("\0").filter(Boolean);

  if (!existsSync(gitDir)) await git("init", "--quiet", "-b", "main");

  // Two backups at once would race on the index. The lock goes with the
  // process that holds it, however that process ends.
  using lock = Deno.openSync(join(gitDir, "helm-backup.lock"), {
    create: true,
    write: true,
  });
  if (!lock.tryLockSync(true)) return null;

  // A restart of helm can kill a backup inside git, and the lock file that
  // git leaves would fail every backup after it.
  const indexLock = join(gitDir, "index.lock");
  if (existsSync(indexLock)) {
    const age = Date.now() - (Deno.statSync(indexLock).mtime?.getTime() ?? 0);
    if (age > STALE_LOCK_MS) Deno.removeSync(indexLock);
  }

  exportDatabase(join(dataDir, "helm.db"), join(dataDir, EXPORT_DIR));
  Deno.writeTextFileSync(join(dataDir, ".gitignore"), IGNORES);
  Deno.writeTextFileSync(join(dataDir, ".gitattributes"), ATTRIBUTES);

  lfs ??= (await tryGit("lfs", "version")).success;
  let needLfs: string[] = [];
  if (lfs) {
    // The filter that turns a file into a pointer, and the hook that pushes
    // the file to LFS beside the commit that points at it.
    await git("lfs", "install", "--local");
    await git("add", "--all");
  } else {
    // Never as ordinary blobs: they would stay in the history for good.
    await git("add", "--all", "--", ".", `:(exclude)${LFS_DIR}`);
    needLfs = (await git(
      "ls-files",
      "--others",
      "--exclude-standard",
      "-z",
      "--",
      LFS_DIR,
    )).split("\0").filter(Boolean);
  }

  const tooLarge: string[] = [];
  const lfsPrefix = `${LFS_DIR}/`;
  for (const path of await stagedPaths("--diff-filter=d")) {
    // The staged size, not the file's: the file may have changed since.
    if (path.startsWith(lfsPrefix)) {
      // Staged is a pointer that holds the real file's size.
      const pointer = await git("cat-file", "-p", `:${path}`);
      const size = Number(/^size (\d+)$/m.exec(pointer)?.[1] ?? 0);
      if (size > maxLfsFileBytes) tooLarge.push(path);
    } else if (
      Number(await git("cat-file", "-s", `:${path}`)) > maxFileBytes
    ) {
      tooLarge.push(path);
    }
  }
  if (tooLarge.length > 0) await git("reset", "--quiet", "--", ...tooLarge);

  const paths = await stagedPaths();
  let committed: string | null = null;
  if (paths.length > 0) {
    committed = commitMessage(paths);
    await git("commit", "--quiet", "--no-verify", "-m", committed);
  }

  const known = await tryGit("remote", "get-url", "origin");
  if (!known.success) await git("remote", "add", "origin", remote);
  else if (known.out.trim() !== remote) {
    await git("remote", "set-url", "origin", remote);
  }
  // Also true when an earlier push failed, so a spell offline catches up.
  const unpushed = await tryGit("rev-list", "--count", "origin/main..HEAD");
  const pushed = !unpushed.success || Number(unpushed.out) > 0;
  // Never forced: history on the remote that is not here stops the backup
  // with an error rather than being replaced.
  if (pushed) {
    // The LFS files first, and not only by the pre-push hook, which a
    // global core.hooksPath would bypass.
    if (lfs) await git("lfs", "push", "origin", "HEAD");
    await git("push", "--quiet", "origin", "HEAD:refs/heads/main");
  }
  return { committed, pushed, tooLarge, needLfs };
}
