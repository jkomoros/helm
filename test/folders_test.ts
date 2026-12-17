import { assertEquals } from "@std/assert";
import { join } from "node:path";
import {
  chooseFolder,
  editDistance,
  folderSuggestions,
} from "../src/host/folders.ts";
import { machineAddresses, onThisMachine } from "../src/web/auth.ts";

const root = Deno.makeTempDirSync({ prefix: "helm-folders-" });
globalThis.addEventListener(
  "unload",
  () => Deno.removeSync(root, { recursive: true }),
);
for (
  const dir of [
    "acme-webapp",
    "helm",
    "helm-old",
    "webap",
    ".hidden",
    "helm/src",
    "helm/test",
  ]
) Deno.mkdirSync(join(root, dir), { recursive: true });
Deno.writeTextFileSync(join(root, "helmfile"), "not a folder");

Deno.test("a path being typed is offered the folders it could go on to", () => {
  assertEquals(folderSuggestions(`${root}/he`), [
    `${root}/helm`,
    `${root}/helm-old`,
  ]);
  // A trailing slash lists what is in it, hidden folders left out.
  assertEquals(folderSuggestions(`${root}/`), [
    `${root}/acme-webapp`,
    `${root}/helm`,
    `${root}/helm-old`,
    `${root}/webap`,
  ]);
  // A folder that is there offers those beside it, and what is in it.
  assertEquals(folderSuggestions(`${root}/helm`), [
    `${root}/helm-old`,
    `${root}/helm/src`,
    `${root}/helm/test`,
  ]);
  assertEquals(folderSuggestions(`${root}/.h`), [`${root}/.hidden`]);
});

Deno.test("a folder that is not there is offered near matches", () => {
  // Held in a longer name, then a typo away.
  assertEquals(folderSuggestions(`${root}/webapp`), [
    `${root}/acme-webapp`,
    `${root}/webap`,
  ]);
  assertEquals(folderSuggestions(`${root}/hlem`), []);
  assertEquals(folderSuggestions(`${root}/hellm`), [`${root}/helm`]);
  assertEquals(folderSuggestions(`${root}/nowhere/x`), []);
  assertEquals(folderSuggestions("relative/path"), []);
  assertEquals(folderSuggestions(""), []);
});

Deno.test("a path typed with ~ keeps it", () => {
  const home = Deno.env.get("HOME")!;
  const first = folderSuggestions("~/")[0];
  if (first) assertEquals(first.startsWith("~/"), true);
  assertEquals(
    folderSuggestions("~").every((dir) => dir.startsWith("~/")),
    true,
  );
  assertEquals(home.length > 0, true);
});

Deno.test("edit distance counts single-character edits", () => {
  assertEquals(editDistance("webapp", "webap"), 1);
  assertEquals(editDistance("helm", "helm"), 0);
  assertEquals(editDistance("", "abc"), 3);
});

Deno.test("the folder dialog gives the folder chosen, or null", async () => {
  // A stand-in for osascript: prints a path, as `POSIX path of` does.
  assertEquals(
    await chooseFolder(["sh", "-c", `echo "${root}/helm/"`, "sh"]),
    `${root}/helm`,
  );
  // Opened at the typed folder when it is one, and only then.
  assertEquals(
    await chooseFolder(["sh", "-c", 'echo "$1"', "sh"], `${root}/helm`),
    `${root}/helm`,
  );
  assertEquals(
    await chooseFolder(["sh", "-c", 'echo "x$1"', "sh"], `${root}/nope`),
    "x",
  );
  // Cancelled, or no dialog at all.
  assertEquals(await chooseFolder(["sh", "-c", "exit 1"]), null);
  assertEquals(await chooseFolder(["/no/such/program"]), null);
});

Deno.test("only a page on this Mac is offered its folder dialog", () => {
  const own = () => ["127.0.0.1", "100.97.1.2"];
  const headers = (forwarded?: string) =>
    new Headers(forwarded ? { "x-forwarded-for": forwarded } : {});
  assertEquals(onThisMachine(headers(), "local", own), true);
  assertEquals(onThisMachine(headers("100.97.1.2"), "me@x.com", own), true);
  // The last entry is the one tailscale serve adds; earlier ones are the
  // client's own say.
  assertEquals(
    onThisMachine(headers("100.97.1.2, 100.64.9.9"), "me@x.com", own),
    false,
  );
  assertEquals(onThisMachine(headers("100.64.9.9"), "me@x.com", own), false);
  assertEquals(onThisMachine(headers(), "me@x.com", own), false);
  assertEquals(machineAddresses().includes("127.0.0.1"), true);
});
