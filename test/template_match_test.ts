import { assertEquals } from "@std/assert";
import { matchTemplates, words } from "../src/client/template-match.ts";
import type { SessionTemplate } from "../src/host/types.ts";

function template(
  id: string,
  fields: Partial<SessionTemplate> = {},
): SessionTemplate {
  return {
    id,
    name: id,
    description: "",
    cwd: null,
    provider: null,
    profile: null,
    model: null,
    mode: null,
    sandbox: null,
    worktree: null,
    instructions: "",
    prompt: "",
    createdAt: "",
    updatedAt: "",
    updatedBy: "",
    ...fields,
  };
}

const helm = template("helm", {
  name: "helm feature",
  cwd: "/Users/someone/Code/helm",
  instructions:
    "Research with sub-agents, have critics review the design, pitch it, " +
    "then implement once approved. Fit the agent bus and providers.",
});
const review = template("review", {
  name: "PR review",
  description: "Review a pull request for bugs",
  instructions: "Read the diff and report correctness bugs, ranked.",
});
const release = template("release", {
  name: "Release notes",
  instructions: "Write release notes from the merged pull requests.",
});

Deno.test("words drops stopwords and short words but keeps known ones", () => {
  assertEquals(words("Fix the CI on a PR, please"), ["fix", "ci", "pr"]);
  assertEquals(words("templates sessions class"), [
    "template",
    "session",
    "class",
  ]);
});

Deno.test("one saved template is still offered when the prompt names it", () => {
  const found = matchTemplates(
    "In helm, when creating a session, suggest relevant templates as chips",
    [helm],
  );
  assertEquals(found.map((each) => each.id), ["helm"]);
});

Deno.test("the fitting template is offered among several", () => {
  const found = matchTemplates(
    "Please review PR 42 for bugs before it lands",
    [helm, review, release],
  );
  assertEquals(found[0]?.id, "review");
});

Deno.test("nothing is offered for a short or unrelated prompt", () => {
  assertEquals(matchTemplates("helm", [helm, review]), []);
  assertEquals(
    matchTemplates("Plan a birthday dinner for six people", [helm, review]),
    [],
  );
  assertEquals(matchTemplates("anything at all here", []), []);
});

Deno.test("one stray shared word is no fit", () => {
  assertEquals(
    matchTemplates("Write a poem about autumn leaves falling", [release]),
    [],
  );
});

Deno.test("a long prompt still finds the template it names", () => {
  const long = "Add a helm feature: " +
    "the sidebar should group sessions by repository, collapse old ones, " +
    "show unread counts, remember which groups were open across reloads, " +
    "and keep keyboard navigation working the way it does today for rows.";
  assertEquals(matchTemplates(long, [helm, review, release])[0]?.id, "helm");
});

Deno.test("the form's folder breaks a tie toward its template", () => {
  const a = template("a", { name: "docs pass", cwd: "/x/one" });
  const b = template("b", { name: "docs pass", cwd: "/x/two" });
  assertEquals(
    matchTemplates("a docs pass over the readme", [a, b], "/x/two")[0]?.id,
    "b",
  );
});
