import { assertEquals, assertThrows } from "@std/assert";
import {
  allowedBy,
  type AllowRule,
  checkRule,
  commandParts,
  suggestRule,
  type Where,
} from "../src/host/allow-rules.ts";

const rule = (
  prefix: string,
  directory: string | null = null,
  provider: AllowRule["provider"] = "antigravity",
): AllowRule => ({
  id: prefix,
  provider,
  prefix,
  directory,
  createdAt: "2026-01-01T00:00:00Z",
});

const where: Where = { cwd: "/work/app", home: "/home/alice" };
const tool = rule("deno task -q tool");
const allows = (command: string, rules = [tool], at = where) =>
  allowedBy(rules, "antigravity", command, at)?.prefix ?? null;

Deno.test("a command beginning with the rule's words is allowed", () => {
  assertEquals(allows("deno task -q tool"), "deno task -q tool");
  assertEquals(allows("deno task -q tool mention a b"), "deno task -q tool");
  assertEquals(allows("deno task -q tool 'two words' \"more\""), tool.prefix);
  assertEquals(allows("  deno   task -q tool\tx  "), tool.prefix);
});

Deno.test("cd parts are allowed around covered commands", () => {
  assertEquals(allows("cd ~/Code/app && deno task -q tool run x"), tool.prefix);
  assertEquals(allows("cd /x; deno task -q tool"), tool.prefix);
  assertEquals(allows("cd /x && deno task -q tool a && cd .."), tool.prefix);
  assertEquals(allows("cd /x && cd /y extra && deno task -q tool"), null);
  // A walk alone is no command a rule covers.
  assertEquals(allows("cd /x"), null);
});

Deno.test("only whole words match", () => {
  assertEquals(allows("deno task -q toolX"), null);
  assertEquals(allows("deno task -q"), null);
  assertEquals(allows("deno task tool"), null);
  assertEquals(allows("deno task -q tool"), tool.prefix);
  assertEquals(allows("DENO task -q tool"), null);
  // Quoting the same word is the same word; joining others to it is not.
  assertEquals(allows("deno task -q 'tool'"), tool.prefix);
  assertEquals(allows("deno task -q 'tool;rm'"), null);
  assertEquals(allows('deno task -q tool"x"'), null);
});

Deno.test("every part must be covered", () => {
  for (
    const command of [
      "deno task -q tool; rm -rf ~",
      "deno task -q tool && rm -rf ~",
      "deno task -q tool || rm -rf ~",
      "deno task -q tool | sh",
      "deno task -q tool & rm -rf ~",
      "deno task -q tool\nrm -rf ~",
      "rm -rf ~; deno task -q tool",
      "deno task -q tool;rm -rf ~",
      "deno task -q tool&&rm",
      "FOO=1 deno task -q tool",
      "sudo deno task -q tool",
    ]
  ) assertEquals(allows(command), null, command);
  assertEquals(
    allows("deno task -q tool | grep x", [tool, rule("grep")]),
    tool.prefix,
  );
});

Deno.test("what the matcher cannot read plainly is asked about", () => {
  for (
    const command of [
      "deno task -q tool $(rm -rf ~)",
      "deno task -q tool `rm -rf ~`",
      'deno task -q tool "$(rm -rf ~)"',
      'deno task -q tool "`id`"',
      "deno task -q tool $HOME",
      "deno task -q tool ${x}",
      "deno task -q tool > ~/.bashrc",
      "deno task -q tool >~/.bashrc",
      "deno task -q tool >> out",
      "deno task -q tool 2> out",
      "deno task -q tool &> out",
      "deno task -q tool < in",
      "deno task -q tool <(rm)",
      "(rm -rf ~); deno task -q tool",
      "deno task -q tool (x)",
      "{ rm; } ; deno task -q tool",
      "deno task -q tool \\; rm",
      "deno task -q tool 'unclosed",
      'deno task -q tool "unclosed',
      "deno task -q tool # hidden",
      "deno task -q tool |& cat",
      "deno task -q tool\r\nrm",
    ]
  ) {
    assertEquals(
      allows(command, [tool, rule("rm"), rule("cat")]),
      null,
      command,
    );
  }
});

Deno.test("redirections that write no file are allowed", () => {
  assertEquals(allows("deno task -q tool x 2>&1"), tool.prefix);
  assertEquals(allows("deno task -q tool x >/dev/null 2>&1"), tool.prefix);
  assertEquals(allows("deno task -q tool 2>/dev/null"), tool.prefix);
  assertEquals(allows("deno task -q tool x2>/dev/null"), null);
  assertEquals(allows("deno task -q tool >/dev/nullx"), null);
});

Deno.test("a rule for a directory covers only commands run in it", () => {
  const scoped = rule("deno task -q tool", "/work/app");
  const run = (command: string, cwd: string | null = "/elsewhere") =>
    allows(command, [scoped], { cwd, home: "/home/alice" });
  assertEquals(run("deno task -q tool"), null);
  assertEquals(run("deno task -q tool", "/work/app"), scoped.prefix);
  assertEquals(run("deno task -q tool", "/work/app/sub"), scoped.prefix);
  assertEquals(run("deno task -q tool", "/work/apple"), null);
  assertEquals(run("cd /work/app && deno task -q tool"), scoped.prefix);
  assertEquals(run("cd /work/app/../other && deno task -q tool"), null);
  assertEquals(run("cd sub && deno task -q tool", "/work/app"), scoped.prefix);
  assertEquals(run("cd .. && deno task -q tool", "/work/app"), null);
  assertEquals(run("cd /work/app && cd .. && deno task -q tool"), null);
  // Where it starts is not known, so a relative cd leads nowhere known.
  assertEquals(run("cd app && deno task -q tool", null), null);
  assertEquals(run("cd - && deno task -q tool", "/work/app"), null);
  assertEquals(
    allows("cd ~/app && deno task -q tool", [rule("deno", "/home/alice")]),
    "deno",
  );
  assertEquals(
    allows("cd ~/app && deno task -q tool", [rule("deno", "/home/alice")], {
      cwd: "/home/alice",
      home: null,
    }),
    null,
  );
});

Deno.test("a rule covers only its own provider, and never Claude", () => {
  assertEquals(
    allowedBy([tool], "codex", "deno task -q tool", where),
    null,
  );
  assertEquals(
    allowedBy([rule("make", null, "codex")], "codex", "make test", where)
      ?.prefix,
    "make",
  );
  assertEquals(
    allowedBy(
      [rule("make", null, "claude" as AllowRule["provider"])],
      "claude",
      "make",
      where,
    ),
    null,
  );
});

Deno.test("a rule that is not plain words matches nothing", () => {
  assertEquals(allows("a; b", [rule("a; b")]), null);
  assertEquals(allows("x", [rule("")]), null);
});

Deno.test("the suggestion leaves off what varies", () => {
  assertEquals(
    suggestRule("cd /x/app && deno task -q tool mention a b", where),
    { prefix: "deno task -q tool", directory: "/x/app" },
  );
  assertEquals(suggestRule("git status --short", where), {
    prefix: "git status",
    directory: "/work/app",
  });
  assertEquals(
    suggestRule("npm run build -- --watch", where)?.prefix,
    "npm run build",
  );
  assertEquals(suggestRule("ls -la /tmp", where)?.prefix, "ls");
  assertEquals(suggestRule("python3 script.py", where)?.prefix, "python3");
  assertEquals(suggestRule("curl https://example.com", where)?.prefix, "curl");
  assertEquals(suggestRule("echo $(id)", where), null);
  assertEquals(suggestRule("cd /x", where), null);
  assertEquals(
    suggestRule("deno task -q tool x", { cwd: null, home: null }),
    { prefix: "deno task -q tool", directory: null },
  );
});

Deno.test("a suggested rule allows the command it came from", () => {
  for (
    const command of [
      "cd /x/app && deno task -q tool mention a b",
      "git status --short",
      "npm run build -- --watch",
    ]
  ) {
    const suggested = suggestRule(command, where)!;
    assertEquals(
      allows(command, [rule(suggested.prefix, suggested.directory)]),
      suggested.prefix,
      command,
    );
  }
});

Deno.test("rules the user writes are checked", () => {
  checkRule("deno task -q tool", null);
  checkRule("deno task -q tool", "/work/app");
  assertThrows(() => checkRule("", null));
  assertThrows(() => checkRule("a && b", null));
  assertThrows(() => checkRule("a $(b)", null));
  assertThrows(() => checkRule("cd", null));
  assertThrows(() => checkRule("deno", "relative"));
  assertThrows(() => checkRule("x".repeat(501), null));
});

Deno.test("parts are read as the shell would split them", () => {
  assertEquals(commandParts("a b && c 'd e'; f|g"), [
    ["a", "b"],
    ["c", "d e"],
    ["f"],
    ["g"],
  ]);
  assertEquals(commandParts("a ''"), [["a", ""]]);
});

Deno.test("Codex's shell wrapper is read through: a rule is for the command", () => {
  const commit = rule("git commit");
  const wrapped = `/bin/zsh -lc "git commit --only -m 'a b' -- docs/x.md"`;
  assertEquals(allows(wrapped, [commit]), "git commit");
  assertEquals(
    allows("bash -c 'cd sub && git commit -m x'", [commit]),
    commit.prefix,
  );
  assertEquals(
    allows("/bin/zsh -l -c 'git commit -m x'", [commit]),
    commit.prefix,
  );
  // What the script holds is read as plainly as any command, or asked.
  assertEquals(
    allows(`/bin/zsh -lc 'git commit -m x && rm -r y'`, [commit]),
    null,
  );
  assertEquals(allows(`/bin/zsh -lc 'git commit -m "$X"'`, [commit]), null);
  // The suggestion names the command, not the shell.
  assertEquals(suggestRule(wrapped, where)?.prefix, "git commit");
  assertEquals(
    suggestRule("/bin/zsh -lc 'git pull --rebase --autostash'", where)?.prefix,
    "git pull",
  );
});

Deno.test("a rule for a shell alone covers nothing, and cannot be written", () => {
  // As "Always allow…" once suggested for every Codex command.
  for (const prefix of ["/bin/zsh", "bash -c", "zsh -lc"]) {
    assertEquals(allows("/bin/zsh -lc 'rm -r build'", [rule(prefix)]), null);
    assertEquals(allows(`${prefix} x`, [rule(prefix)]), null);
    assertThrows(() => checkRule(prefix, null));
  }
  // A script a shell runs by its path is a command like any other.
  checkRule("bash scripts/build.sh", null);
  assertEquals(
    allows("bash scripts/build.sh --fast", [rule("bash scripts/build.sh")]),
    "bash scripts/build.sh",
  );
});
