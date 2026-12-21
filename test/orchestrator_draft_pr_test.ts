import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import {
  helmWhoami,
  orchestratorInstructions,
} from "../src/host/orchestrator.ts";

Deno.test("the orchestrator checks open PRs, and its sub-agents claim with a draft and land it", () => {
  for (const bus of [true, false]) {
    const text = orchestratorInstructions("/helm", bus, 'the helm "work"')
      .replace(/\s+/g, " ");
    assertStringIncludes(text, "`gh pr list --state open` (drafts included)");
    assertStringIncludes(text, "start no duplicate");
    assertStringIncludes(text, "about a day");
    assertStringIncludes(
      text,
      '`git commit --allow-empty -m "WIP: <feature>"`',
    );
    assertStringIncludes(text, "`gh pr create --draft --base main`");
    assertStringIncludes(text, 'and that the helm "work" is working on it');
    assertStringIncludes(text, "repository is public");
    assertStringIncludes(text, "Lands it through that same PR");
    // Ready before the squash, and no second PR.
    assert(
      text.indexOf("`gh pr ready`") < text.indexOf("`gh pr merge --squash`"),
    );
    assert(!text.includes("opens a PR with `gh pr create`"));
  }
});

Deno.test("a draft PR names the helm by its mark and name, never its host", () => {
  assertEquals(
    helmWhoami({ name: "work", mark: "🌩" }),
    'the helm "🌩 work"',
  );
  assertEquals(helmWhoami({ name: "work" }), 'the helm "work"');
  assertEquals(helmWhoami({}), "a helm");
});
