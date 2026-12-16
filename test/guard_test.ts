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
      [`git -C ${helm} merge --ff-only feature`, tree],
      [
        `cd ${helm} && git merge --ff-only feature && git push origin main`,
        tree,
      ],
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
