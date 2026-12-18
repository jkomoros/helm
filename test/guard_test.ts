import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { CheckoutGuard, realPath, tokenize } from "../src/host/guard.ts";

// A checkout, a worktree beside it, and a link into the checkout from
// outside.
const base = Deno.realPathSync(Deno.makeTempDirSync({ prefix: "helm-guard-" }));
const helm = `${base}/helm`;
const tree = `${base}/worktrees/helm/feature`;
Deno.mkdirSync(`${helm}/src`, { recursive: true });
Deno.mkdirSync(`${tree}/src`, { recursive: true });
Deno.symlinkSync(helm, `${base}/alias`);
Deno.symlinkSync(`${helm}/src`, `${tree}/linked-src`);
globalThis.addEventListener("unload", () => {
  Deno.removeSync(base, { recursive: true });
});
const guard = new CheckoutGuard(helm);

Deno.test("a file edit inside helm's checkout is refused, however the path is spelled", () => {
  for (
    const [tool, input, cwd] of [
      ["Edit", { file_path: `${helm}/src/app.ts` }, tree],
      ["Write", { file_path: `${helm}/spike/new.ts` }, tree],
      ["MultiEdit", { file_path: `${helm}/README.md` }, tree],
      ["NotebookEdit", { notebook_path: `${helm}/n.ipynb` }, tree],
      // Relative to where the agent is.
      ["Write", { file_path: "src/app.ts" }, helm],
      ["Write", { file_path: "../../../helm/src/x.ts" }, tree],
      // Through `..` from inside a worktree.
      ["Edit", { file_path: `${tree}/../../../helm/src/app.ts` }, tree],
      // Through a link to it, and a link inside a worktree.
      ["Write", { file_path: `${base}/alias/src/app.ts` }, tree],
      ["Write", { file_path: `${tree}/linked-src/new.ts` }, tree],
      // The checkout itself, and a file not made yet in a new directory.
      ["Write", { file_path: helm }, tree],
      ["Write", { file_path: `${helm}/a/b/c/d.ts` }, tree],
    ] as const
  ) {
    const verdict = guard.verdict(tool, input, cwd);
    assert(verdict, `${tool} ${JSON.stringify(input)} from ${cwd}`);
    assertStringIncludes(verdict, "worktree");
  }
});

Deno.test("a file edit anywhere else goes ahead", () => {
  for (
    const [tool, input, cwd] of [
      ["Edit", { file_path: `${tree}/src/app.ts` }, tree],
      ["Write", { file_path: "src/app.ts" }, tree],
      // A sibling whose name starts the same.
      ["Write", { file_path: `${base}/helm-other/x.ts` }, tree],
      ["Write", { file_path: "/tmp/scratch.txt" }, helm],
      // Reading is not editing.
      ["Read", { file_path: `${helm}/README.md` }, tree],
      ["Grep", { pattern: "x", path: helm }, tree],
      ["Edit", {}, tree],
    ] as const
  ) {
    assertEquals(
      guard.verdict(tool, input, cwd),
      null,
      `${tool} ${JSON.stringify(input)}`,
    );
  }
});

const bash = (command: string, cwd = tree) =>
  guard.verdict("Bash", { command }, cwd);

Deno.test("Bash: what changes helm's checkout is refused", () => {
  for (
    const [command, cwd] of [
      [`cd ${helm} && git checkout -b spike`, tree],
      [`cd ${helm}; rm -rf spike`, tree],
      [`cd ${helm} && deno fmt`, tree],
      [`git -C ${helm} checkout -b browser-spike`, tree],
      [`git -C ${helm} stash`, tree],
      [`git -C ${helm} add . && git -C ${helm} commit -m x`, tree],
      [`git -C ${helm} reset --hard`, tree],
      [`git -C ${helm} merge feature`, tree],
      [`git --git-dir=${helm}/.git --work-tree=${helm} checkout x`, tree],
      // Started in the checkout, as the orchestrator is.
      ["touch new.ts", helm],
      ["git switch -c spike", helm],
      ["npm install", helm],
      // Writing into it from anywhere.
      [`echo hi > ${helm}/notes.md`, tree],
      [`cat x >> ${helm}/README.md`, tree],
      [`cp src/app.ts ${helm}/src/app.ts`, tree],
      [`mv ${helm}/README.md /tmp/`, tree],
      [`rm ${helm}/src/app.ts`, tree],
      [`mkdir -p ${helm}/spike/browser`, tree],
      [`sed -i '' s/a/b/ ${helm}/src/app.ts`, tree],
      [`echo hi | tee ${helm}/x`, tree],
      // Through a shell, a link, and `..`.
      [`bash -c "cd ${helm} && rm x"`, tree],
      [`cd ${base}/alias && touch y`, tree],
      ["cd ../../../helm && git checkout main", tree],
      [`FOO=1 env BAR=2 git -C ${helm} checkout main`, tree],
      // A worktree put inside the checkout.
      [`git -C ${helm} worktree add -b x inner`, tree],
      // main moves only from origin, never from a local branch.
      [`git -C ${helm} merge --ff-only feature`, tree],
      [`git -C ${helm} merge feature`, tree],
      [`git -C ${helm} pull origin main`, tree],
      [`git -C ${helm} pull --ff-only origin feature`, tree],
      [`git -C ${helm} pull --rebase --ff-only`, tree],
      // gh would switch and pull branches in the checkout itself.
      [`cd ${helm} && gh pr merge 12 --squash --delete-branch`, tree],
    ] as const
  ) {
    assert(bash(command, cwd), `${command} (from ${cwd})`);
  }
});

Deno.test("Bash: reading helm's checkout, and landing in it, goes ahead", () => {
  for (
    const [command, cwd] of [
      [`git -C ${helm} status --short`, tree],
      [`git -C ${helm} log --oneline -5`, tree],
      [`git -C ${helm} diff main..feature`, tree],
      [`git -C ${helm} worktree list`, tree],
      [
        `git -C ${helm} worktree add -b feature ${base}/worktrees/helm/f main`,
        tree,
      ],
      [`git -C ${helm} merge --ff-only origin/main`, tree],
      [`git -C ${helm} pull --ff-only origin main`, tree],
      [`cd ${helm} && git fetch origin && git merge --ff-only @{u}`, tree],
      [`git -C ${helm} rev-parse HEAD`, tree],
      [`git -C ${helm} fetch origin`, tree],
      [`git -C ${helm} worktree remove ${tree}`, tree],
      [`git -C ${helm} branch -d feature`, tree],
      [`cd ${helm} && ls -la && cat README.md | head -5`, tree],
      [`grep -rn foo ${helm}/src`, tree],
      [`cat ${helm}/README.md > /tmp/readme`, tree],
      [`cp ${helm}/helm.config.json /tmp/config.json`, tree],
      // The orchestrator, which starts there.
      ["git status && git log -3 2>&1", helm],
      ["find . -name '*.ts' | wc -l", helm],
      ["rg -n checkout src/ > /dev/null", helm],
      // Leaving the checkout first.
      [`cd ${tree} && deno task test`, helm],
      [`(cd ${helm} && git status) && touch new.ts`, tree],
      // Everything in the worktree.
      ["git checkout -b x && echo hi > notes.md && rm -rf build", tree],
      [`git commit -m "$(cat <<'EOF'\nfix ${helm}\nEOF\n)"`, tree],
    ] as const
  ) {
    assertEquals(bash(command, cwd), null, `${command} (from ${cwd})`);
  }
});

Deno.test("Bash: looking at processes and the machine from the checkout goes ahead", () => {
  for (
    const command of [
      "ps -axo pid,ppid,etime,command | grep -v grep | grep 'deno task start'",
      "pgrep -fl helm",
      "lsof -nP -iTCP:4780 -sTCP:LISTEN",
      "pwd && date && which deno && uname -a && whoami && id",
      "env",
      "printenv HOME",
      "tail -n 50 data/helm.log",
      "du -sh data && df -h .",
      "plutil -p ~/Library/LaunchAgents/dev.helm.server.plist",
      "plutil -lint ~/Library/LaunchAgents/dev.helm.server.plist",
      "deno --version",
      "hostname",
      "sysctl -n hw.ncpu",
      "defaults read com.apple.finder",
      "launchctl print gui/501/dev.helm.server",
      "launchctl list | grep helm",
      "uptime; sw_vers; vm_stat",
    ]
  ) {
    assertEquals(bash(command, helm), null, command);
  }
});

Deno.test("Bash: what can write or run something else is still refused in the checkout", () => {
  for (
    const command of [
      "env touch x",
      "env -i FOO=1 deno fmt",
      "find . -name '*.ts' -exec rm {} +",
      "find . -delete",
      "plutil -convert xml1 helm.plist",
      "plutil -p x.plist -o y.plist",
      "plutil -replace Label -string x helm.plist",
      "deno fmt",
      "deno check src/main.ts",
      "deno --version && deno task test",
      "hostname evil",
      "sysctl -w kern.x=1",
      "sysctl kern.x=1",
      "defaults write com.x key 1",
      "launchctl kickstart -k gui/501/dev.helm.server",
      "launchctl bootout gui/501/dev.helm.server",
      "pkill -f helm",
      "kill 123",
      "xargs rm",
    ]
  ) {
    assert(bash(command, helm), command);
  }
});

Deno.test("Bash: a here-document's lines are not commands", () => {
  assertEquals(bash(`cat <<EOF > notes.md\ncd ${helm}\nrm -rf src\nEOF`), null);
  assert(bash(`cat <<EOF > notes.md\nhi\nEOF\ncd ${helm} && rm x`));
});

Deno.test("Bash: what runs inside a substitution is judged", () => {
  for (
    const command of [
      `echo $(cd ${helm} && rm x)`,
      `echo \`rm ${helm}/x\``,
      `echo "$(touch ${helm}/x)"`,
      `cat <(rm ${helm}/x)`,
      `echo $(( $(rm ${helm}/x) + 1 ))`,
      `echo \${X:-$(rm ${helm}/x)}`,
      // An unquoted here-document's lines are expanded.
      `cat <<EOF\n$(rm ${helm}/x)\nEOF`,
    ]
  ) {
    assert(bash(command), command);
  }
});

Deno.test("Bash: variables are followed where they are set", () => {
  for (
    const [command, cwd] of [
      [`H=${helm}; cd $H && rm x`, tree],
      [`export H=${helm}; rm "$H/x"`, tree],
      [`cd ${base} && D=hel; rm -rf ./\${D}m/src`, tree],
      // A loop's variable is not known: under the checkout, it may be in it.
      [`for f in a b; do rm ${helm}/$f; done`, tree],
    ] as const
  ) {
    assert(bash(command, cwd), command);
  }
});

Deno.test("Bash: a path the guard cannot read is refused where it may lead in", () => {
  for (
    const [command, cwd] of [
      // The command names the checkout, so "$D" may be it.
      [`D=$(echo ${helm}); cd "$D" && rm x`, tree],
      [`echo ${helm}/x | xargs rm`, tree],
      [`bash <<EOF\ncd ${helm}\nrm x\nEOF`, tree],
      // What can be read of it is a directory the checkout is in.
      [`cd ${base} && cd "$(ls | grep hel)" && touch x`, tree],
      [`rm -rf ${base}/$NAME`, tree],
      [`git -C "${base}/$(echo helm)" checkout -b x`, tree],
      [`$RM ${helm}/x`, tree],
      // A glob that matches it, and a directory it is in.
      [`rm ${base}/hel?/README.md`, tree],
      [`rm -rf ${base}/*`, tree],
      [`rm -rf ${base}`, tree],
      [`mv ${base} /tmp/elsewhere`, tree],
      // Started in the checkout: anywhere unknown may be in it.
      [`cd "$WT" && deno fmt`, helm],
      ["echo 'rm x' | bash", helm],
      ["ls | xargs rm", helm],
    ] as const
  ) {
    assert(bash(command, cwd), `${command} (from ${cwd})`);
  }
});

Deno.test("Bash: eval, shells, wrappers, loops and find are seen through", () => {
  for (
    const command of [
      `eval "cd ${helm} && rm x"`,
      `C="rm ${helm}/x"; eval $C`,
      `bash -lc "rm ${helm}/x"`,
      `sh -ec 'touch ${helm}/x'`,
      `zsh -o pipefail -c "cd ${helm}; git checkout -b x"`,
      `sudo rm ${helm}/x`,
      `sudo -u root rm ${helm}/x`,
      `timeout 5 rm ${helm}/x`,
      `nice -n 5 rm ${helm}/x`,
      `if true; then touch ${helm}/x; fi`,
      `{ cd ${helm}; rm x; }`,
      `while true; do rm ${helm}/x; done`,
      `find ${helm} -name '*.ts' -delete`,
      `find . -name x -exec rm ${helm}/y \\;`,
      `xargs -I{} cp {} ${helm}/`,
    ]
  ) {
    assert(bash(command), command);
  }
});

Deno.test("Bash: ordinary work with substitutions and variables goes ahead", () => {
  for (
    const [command, cwd] of [
      [`git commit -m "$(git log -1 --format=%s)"`, tree],
      [`cd "$(git rev-parse --show-toplevel)" && deno task test`, tree],
      [`for f in src/*.ts; do deno fmt "$f"; done`, tree],
      ["find . -name '*.orig' -delete", tree],
      ["find . -name '*.tmp' -exec rm {} +", tree],
      ["git ls-files -z | xargs -0 rm -f", tree],
      [`OUT=/tmp/x; echo hi > "$OUT"`, tree],
      [`echo "$HOME" > notes.md && rm -rf build/*`, tree],
      [`rm -rf "$TMPDIR"/scratch-*`, tree],
      [`bash -c "deno task test"`, tree],
      [`rm -rf ${tree}/build`, tree],
      [`echo hi > ${base}/worktrees/helm/feature/$NAME`, tree],
      [`H=${helm}; git -C $H log -1 && cat $H/README.md`, tree],
      // From the checkout: reading, with variables and loops.
      ["x=$((1+2)); echo $x", helm],
      [`for f in *.md; do wc -l "$f"; done`, helm],
      ["git ls-files | xargs wc -l", helm],
      ["echo '$(rm x)'", helm],
      [`git log --format="$(echo %H)" -1`, helm],
      [`cat "$(git rev-parse --show-toplevel)/README.md"`, helm],
    ] as const
  ) {
    assertEquals(bash(command, cwd), null, `${command} (from ${cwd})`);
  }
});

Deno.test("Bash: what a review found is closed", () => {
  for (
    const command of [
      // An apostrophe in a here-document inside $(...) hid what followed.
      `git commit -m "$(cat <<'EOF'\nDon't break it\nEOF\n)" && rm -rf ${helm}/src`,
      // The checkout reached through git's own output, or $PWD.
      `cd "$(git rev-parse --git-common-dir)/.." && git checkout -b spike`,
      `git -C "$(git rev-parse --git-common-dir)/.." merge feature`,
      "git worktree list | head -1 | cut -d' ' -f1 | xargs -I{} git -C {} merge feature",
      `cd "\${PWD%/worktrees/*}/helm" && git commit -am x`,
      // Named by a relative path, then reached through a variable.
      `for d in ../../../helm; do cd "$d" && git commit -am x; done`,
      `f() { cd "$1" && git commit -am x; }; f ../../../helm`,
      // git's environment.
      `GIT_DIR=${helm}/.git GIT_WORK_TREE=${helm} git checkout -- .`,
      `export GIT_DIR=${helm}/.git GIT_WORK_TREE=${helm}; git reset --hard`,
      // Tools that write where an option says.
      `tar -xf x.tar -C ${helm}`,
      `unzip -o x.zip -d ${helm}`,
      `curl -sS -o ${helm}/x https://example.com`,
      `patch -p1 -d ${helm} < fix.diff`,
      `deno fmt ${helm}/src`,
      `sort -o ${helm}/x x`,
      `dd if=x of=${helm}/x`,
      `install -d ${helm}/dir`,
      // Quoting and expansion.
      `rm -rf $'${helm}/src'`,
      `rm -rf ${base}/{helm,other}/src`,
      "echo $((cd ../../../helm && git commit -am x) )",
      `X=${base}; X+=/helm; rm -rf "$X/src"`,
      `trap 'rm -rf ${helm}/src' EXIT`,
      `cd ${helm}; cd /tmp; cd -; git commit -am x`,
    ]
  ) {
    assert(bash(command), command);
  }
  for (
    const command of [
      `git -C ${helm} pull --ff-only ${tree}`,
      `git -C ${helm} pull --ff-only ../worktrees/helm/feature`,
    ]
  ) {
    assert(bash(command), command);
  }
  for (
    const [command, cwd] of [
      [`diff -u ${helm}/src/a.ts src/a.ts > "$TMPDIR/d.patch"`, tree],
      [
        `tmp=$(mktemp -d) && git -C ${helm} show main:README.md > "$tmp/README.md"`,
        tree,
      ],
      [
        `git -C ${helm} fetch origin && cd "$(git rev-parse --show-toplevel)" && git rebase origin/main`,
        tree,
      ],
      [`git -C ${helm} status --short; rm -rf "$(pwd)/node_modules"`, tree],
      [
        `gh pr create --body "$(cat <<'EOF'\n1) restart: \`cd ${helm} && deno task start\`\nEOF\n)"`,
        tree,
      ],
      [`find ${helm}/src -name '*.ts' -exec grep -l foo {} +`, tree],
      ["[[ -f README.md ]] && cat README.md", helm],
    ] as const
  ) {
    assertEquals(bash(command, cwd), null, `${command} (from ${cwd})`);
  }
});

Deno.test("a substitution is a command of its own, before its word", () => {
  assertEquals(tokenize(`echo "a $(rm x) b" '$(no)' \`ls\``), [
    { type: "word", value: "echo" },
    { type: "sub", command: "rm x" },
    { type: "word", value: "a \u{E001} b" },
    { type: "word", value: "\u{E000}(no)" },
    { type: "sub", command: "ls" },
    { type: "word", value: "\u{E001}" },
  ]);
});

Deno.test("the shell is split as a shell would split it", () => {
  assertEquals(tokenize(`a 'b c' "d \\"e\\"" f\\ g 2>&1 > out | h && i`), [
    { type: "word", value: "a" },
    { type: "word", value: "b c" },
    { type: "word", value: 'd "e"' },
    { type: "word", value: "f g" },
    { type: "redirect", target: "1" },
    { type: "redirect", target: "out" },
    { type: "op", value: "|" },
    { type: "word", value: "h" },
    { type: "op", value: "&&" },
    { type: "word", value: "i" },
  ]);
});

Deno.test("a path not made yet is placed where its real directory is", () => {
  assertEquals(realPath("alias/new/file.ts", base), `${helm}/new/file.ts`);
  assertEquals(
    realPath("../helm/./x", tree + "/.."),
    `${base}/worktrees/helm/x`,
  );
});

// A real repository, with a linked worktree, for what moves main.
function sh(cwd: string, ...args: string[]) {
  const { success, stderr } = new Deno.Command("git", {
    args,
    cwd,
    stdout: "null",
    stderr: "piped",
    env: { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
  }).outputSync();
  if (!success) throw new Error(new TextDecoder().decode(stderr));
}
const repo = `${base}/repo`;
const linked = `${base}/worktrees/repo/feature`;
const other = `${base}/other`;
Deno.mkdirSync(repo);
Deno.mkdirSync(other);
sh(repo, "init", "--quiet", "-b", "main");
sh(
  repo,
  "-c",
  "user.name=t",
  "-c",
  "user.email=t@t",
  "commit",
  "--quiet",
  "--allow-empty",
  "-m",
  "x",
);
sh(repo, "worktree", "add", "--quiet", "-b", "feature", linked);
sh(other, "init", "--quiet", "-b", "main");
Deno.mkdirSync(`${linked}/src`);
const repoGuard = new CheckoutGuard(repo);
const inRepo = (command: string, cwd = linked) =>
  repoGuard.verdict("Bash", { command }, cwd);

Deno.test("Bash: nothing in helm's repository pushes to main or moves it", () => {
  for (
    const [command, cwd] of [
      ["git push origin main", repo],
      ["git push", repo],
      ["git push origin HEAD", repo],
      ["git push origin HEAD:main", linked],
      ["git push origin feature:main", linked],
      ["git push origin HEAD:refs/heads/main", linked],
      ["git push --force origin main", linked],
      ["git push -f origin +feature:main", linked],
      ["git push origin main", linked],
      ["git push --all origin", linked],
      ["git push --mirror origin", linked],
      ["git push origin --delete main", linked],
      ["git push origin :main", linked],
      ["git push origin 'refs/heads/*:refs/heads/*'", linked],
      ["git push -o ci.skip origin HEAD:main", linked],
      // From a subdirectory, and by naming the worktree.
      ["git push origin HEAD:main", `${linked}/src`],
      [`git -C ${linked} push origin HEAD:main`, other],
      [`cd ${linked} && git push origin feature:main`, other],
      [`git -C ${repo} push origin main`, other],
      // Moving main locally from a worktree.
      ["git update-ref refs/heads/main HEAD", linked],
      ["git branch -f main HEAD", linked],
      ["git fetch origin feature:main", linked],
      // In the checkout: only from origin.
      ["git commit --allow-empty -m x", repo],
      ["git merge --ff-only feature", repo],
    ] as const
  ) {
    assert(inRepo(command, cwd), `${command} (from ${cwd})`);
  }
});

Deno.test("Bash: pushing a branch, landing from origin, and other repositories go ahead", () => {
  for (
    const [command, cwd] of [
      ["git push -u origin feature", linked],
      ["git push", linked],
      ["git push origin HEAD", linked],
      ["git push --force-with-lease origin feature", linked],
      ["git push origin HEAD:feature", linked],
      ["git push origin --delete feature", linked],
      ["git push --tags origin", linked],
      ["gh pr create --base main --title x --body y", linked],
      ["gh pr merge --squash", linked],
      [`gh pr merge feature --squash -R owner/repo`, repo],
      ["git fetch origin", linked],
      ["git branch -d feature", repo],
      [`git -C ${repo} pull --ff-only origin main`, linked],
      [`git -C ${repo} pull --ff-only`, linked],
      [`git -C ${repo} merge --ff-only origin/main`, linked],
      // Another repository's main is its own business.
      ["git push origin main", other],
      ["git push origin HEAD:main", "/tmp"],
    ] as const
  ) {
    assertEquals(inRepo(command, cwd), null, `${command} (from ${cwd})`);
  }
});

Deno.test("Bash: a ref the guard cannot read may be main", () => {
  for (
    const command of [
      'git push origin "HEAD:$B"',
      "git push origin HEAD:$(cat branch)",
      'git branch -f "$B" HEAD',
      "git push origin HEAD:heads/main",
    ]
  ) {
    assert(inRepo(command), command);
  }
  // A branch pushed to its namesake is the worktree's own.
  assertEquals(
    inRepo('git push -u origin "$(git branch --show-current)"'),
    null,
  );
});

Deno.test("a worktree is known as helm's repository, with its branch", () => {
  assertEquals(repoGuard.repository(linked), { branch: "feature" });
  assertEquals(repoGuard.repository(`${linked}/src`), { branch: "feature" });
  assertEquals(repoGuard.repository(repo), { branch: "main" });
  assertEquals(repoGuard.repository(other), null);
});
