import { assert, assertEquals } from "@std/assert";
import { pageOnly, serverModules } from "../src/web/assets.ts";

const projectDir = new URL("..", import.meta.url).pathname.replace(/\/$/, "");

Deno.test("the server's modules are those main.ts reaches, the page's are not", async () => {
  const server = await serverModules(projectDir);
  for (const path of ["main.ts", "src/host/host.ts", "src/web/server.ts"]) {
    assert(server.has(path), path);
  }
  // The page is bundled when the server starts, not imported by it.
  assert(!server.has("src/client/app.ts"));
  assert(!server.has("src/client/main.ts"));
});

Deno.test("only a change outside the server's modules goes live without a restart", () => {
  const server = new Set([
    "main.ts",
    "src/host/host.ts",
    "src/client/model.ts",
  ]);
  const only = (...changed: string[]) => pageOnly(changed, server);
  assertEquals(only("src/client/app.ts", "src/client/styles.css"), true);
  assertEquals(
    only("src/web/favicon.svg", "README.md", "test/x_test.ts"),
    true,
  );
  assertEquals(only("docs/agent-bus.md", "scripts/backup.ts"), true);
  // The server imports this page file, so it restarts.
  assertEquals(only("src/client/app.ts", "src/client/model.ts"), false);
  assertEquals(only("src/host/host.ts"), false);
  // Not modules, but read at start or by the runtime.
  assertEquals(only("deno.jsonc"), false);
  assertEquals(only("deno.lock"), false);
  assertEquals(only("src/web/server.ts"), false);
  assertEquals(only("helm.config.example.json"), false);
});

Deno.test("the page turns off iOS text inflation", async () => {
  const css = await Deno.readTextFile(`${projectDir}/src/client/styles.css`);
  const rule = css.match(/\nhtml \{([^}]*)\}/)?.[1] ?? "";
  assert(rule.includes("-webkit-text-size-adjust: 100%"), rule);
  assert(/(^|[^-])text-size-adjust: 100%/.test(rule), rule);
});
