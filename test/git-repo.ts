/**
 * Temporary git repositories for tests: a primary checkout on `main` with one
 * commit, and a directory beside it for the worktrees helm makes.
 */

export function git(dir: string, ...args: string[]): string {
  const { success, stdout, stderr } = new Deno.Command("git", {
    args: ["-C", dir, ...args],
    stdout: "piped",
    stderr: "piped",
    env: {
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
    },
  }).outputSync();
  if (!success) {
    throw new Error(
      `git ${args.join(" ")}: ${new TextDecoder().decode(stderr)}`,
    );
  }
  return new TextDecoder().decode(stdout).trim();
}

export interface TempRepo {
  /** The primary checkout, by its real path. */
  dir: string;
  /** Where worktrees go when the repository has none to put them beside. */
  worktreesRoot: string;
  remove(): void;
}

/** A repository named `name` with README.md and src/app.ts committed. */
export function tempRepo(name = "proj"): TempRepo {
  const base = Deno.realPathSync(
    Deno.makeTempDirSync({ prefix: "helm-repo-" }),
  );
  const dir = `${base}/${name}`;
  Deno.mkdirSync(`${dir}/src`, { recursive: true });
  git(dir, "init", "--quiet", "--initial-branch=main");
  Deno.writeTextFileSync(`${dir}/README.md`, "# proj\n");
  Deno.writeTextFileSync(`${dir}/src/app.ts`, "export const x = 1;\n");
  Deno.writeTextFileSync(`${dir}/.gitignore`, "data/\n");
  git(dir, "add", ".");
  git(dir, "commit", "--quiet", "-m", "first");
  return {
    dir,
    worktreesRoot: `${base}/worktrees`,
    remove: () => Deno.removeSync(base, { recursive: true }),
  };
}
