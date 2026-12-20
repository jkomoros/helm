import { assert, assertEquals } from "@std/assert";
import { join } from "node:path";
import {
  configFingerprint,
  configState,
  watchConfig,
} from "../src/config-watch.ts";

const load = (path: string) => () => JSON.parse(Deno.readTextFileSync(path));

Deno.test("a config is changed when its JSON is, not its spacing, and says why it would not load", () => {
  const dir = Deno.makeTempDirSync({ prefix: "helm-config-" });
  try {
    const path = join(dir, "helm.config.json");
    assertEquals(configFingerprint(path), "");
    Deno.writeTextFileSync(path, '{"port": 1}');
    const started = configFingerprint(path);
    Deno.writeTextFileSync(path, '{\n  "port":   1\n}\n');
    assertEquals(configState(path, started, load(path)), {
      changed: false,
      error: null,
    });
    Deno.writeTextFileSync(path, '{"port": 2}');
    assertEquals(configState(path, started, load(path)), {
      changed: true,
      error: null,
    });
    Deno.writeTextFileSync(path, '{"port": ');
    const broken = configState(path, started, load(path));
    assertEquals(broken.changed, true);
    assert(broken.error);
  } finally {
    Deno.removeSync(dir, { recursive: true });
  }
});

Deno.test("watchConfig reports a change saved by renaming over the file", async () => {
  const dir = Deno.makeTempDirSync({ prefix: "helm-config-" });
  const path = join(dir, "helm.config.json");
  Deno.writeTextFileSync(path, '{"port": 1}');
  const started = configFingerprint(path);
  let heard: () => void = () => {};
  const reported = new Promise<{ changed: boolean }>((resolve) =>
    heard = () => resolve(state!)
  );
  let state: { changed: boolean } | undefined;
  const stop = watchConfig(path, started, load(path), (s) => {
    state = s;
    heard();
  });
  try {
    // Let the watch begin before the change.
    await new Promise((resolve) => setTimeout(resolve, 100));
    Deno.writeTextFileSync(join(dir, "other.txt"), "x");
    Deno.writeTextFileSync(join(dir, ".tmp"), '{"port": 2}');
    Deno.renameSync(join(dir, ".tmp"), path);
    assertEquals((await reported).changed, true);
  } finally {
    stop();
    Deno.removeSync(dir, { recursive: true });
  }
});
