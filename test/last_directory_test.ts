import { assertEquals } from "@std/assert";
import {
  openingDirectory,
  readLastDirectory,
  writeLastDirectory,
} from "../src/client/last-directory.ts";

function memory(): Pick<Storage, "getItem" | "setItem"> {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
  };
}

Deno.test("the last directory chosen is read back, with its worktree choice", () => {
  const storage = memory();
  assertEquals(readLastDirectory(storage), null);
  writeLastDirectory(storage, { cwd: "~/Code/app", worktree: false });
  assertEquals(readLastDirectory(storage), {
    cwd: "~/Code/app",
    worktree: false,
  });
  writeLastDirectory(storage, { cwd: "~/Code/site" });
  assertEquals(readLastDirectory(storage), { cwd: "~/Code/site" });
});

Deno.test("a blank directory is not kept, and junk reads as none", () => {
  const storage = memory();
  writeLastDirectory(storage, { cwd: "~/Code/app" });
  writeLastDirectory(storage, { cwd: "  " });
  assertEquals(readLastDirectory(storage)?.cwd, "~/Code/app");
  storage.setItem("helm.lastDirectory", "{not json");
  assertEquals(readLastDirectory(storage), null);
  storage.setItem("helm.lastDirectory", JSON.stringify({ cwd: 3 }));
  assertEquals(readLastDirectory(storage), null);
  assertEquals(readLastDirectory(null), null);
});

Deno.test("storage that refuses is no storage", () => {
  const refusing = {
    getItem: () => {
      throw new Error("denied");
    },
    setItem: () => {
      throw new Error("denied");
    },
  };
  writeLastDirectory(refusing, { cwd: "~/Code/app" });
  assertEquals(readLastDirectory(refusing), null);
});

Deno.test("the form opens on the last choice, else the open session's", () => {
  assertEquals(
    openingDirectory({ cwd: "~/Code/app" }, "~/Code/site"),
    "~/Code/app",
  );
  assertEquals(openingDirectory(null, "~/Code/site"), "~/Code/site");
  assertEquals(openingDirectory(null, null), null);
});

Deno.test("a last directory now a symlink reads as the folder it stands for", () => {
  const storage = memory();
  writeLastDirectory(storage, { cwd: "/Users/alice/Code/app-old" });
  assertEquals(
    readLastDirectory(storage, {
      "/Users/alice/Code/app-old": "/Users/alice/Code/app",
    }),
    { cwd: "/Users/alice/Code/app" },
  );
  assertEquals(
    readLastDirectory(storage, {})?.cwd,
    "/Users/alice/Code/app-old",
  );
});
