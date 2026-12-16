import { assertEquals } from "@std/assert";
import { branchName, validBranchName } from "../src/branch-name.ts";

Deno.test("a branch is a few meaningful words of the prompt", () => {
  assertEquals(
    branchName("Please fix the login redirect loop on Safari"),
    "fix-login-redirect-loop",
  );
  assertEquals(
    branchName("I want you to add dark mode to the settings page"),
    "add-dark-mode-settings",
  );
  assertEquals(
    branchName("Can you make the sidebar collapsible?"),
    "sidebar-collapsible",
  );
  assertEquals(
    branchName("Don't crash on empty logs"),
    "dont-crash-empty-logs",
  );
  assertEquals(branchName("Café über naïve"), "cafe-uber-naive");
});

Deno.test("a branch stays short", () => {
  const name = branchName(
    "internationalization localization accessibility performance",
  );
  assertEquals(name, "internationalization");
  assertEquals(
    branchName("supercalifragilisticexpialidociousandthensome words"),
    "supercalifragilisticexpialidoc",
  );
  assert30(branchName("refactor the websocket reconnection backoff logic"));
});

function assert30(name: string) {
  assertEquals(name.length <= 30, true, name);
  assertEquals(validBranchName(name), true, name);
}

Deno.test("a prompt of only stopwords keeps them; one of no words falls back", () => {
  assertEquals(branchName("What is this?"), "what-is-this");
  assertEquals(branchName("!!! ??? …"), "work");
  assertEquals(branchName("🙂", "session-1a2b3c4d"), "session-1a2b3c4d");
  assertEquals(branchName("", "session-x"), "session-x");
});
