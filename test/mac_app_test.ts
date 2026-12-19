import { assert } from "@std/assert";

// The Mac app's quit guard (apps/macos/quit-guard.swift), built and run with
// its own test. Only where Swift is: on a Mac with Xcode's command line tools.
const swiftc = Deno.build.os === "darwin" &&
  (await new Deno.Command("sh", { args: ["-c", "command -v swiftc"] }).output())
    .success;

Deno.test({
  name: "the Mac app's quit guard holds a quit only while agents work",
  ignore: !swiftc,
  async fn() {
    const dir = Deno.makeTempDirSync({ prefix: "helm-swift-" });
    try {
      const root = new URL("../apps/macos/", import.meta.url).pathname;
      const built = await new Deno.Command("swiftc", {
        args: [
          "-parse-as-library",
          "-o",
          `${dir}/quit-guard-test`,
          `${root}quit-guard.swift`,
          `${root}test/quit-guard-test.swift`,
        ],
      }).output();
      const decoder = new TextDecoder();
      assert(built.success, decoder.decode(built.stderr));
      const run = await new Deno.Command(`${dir}/quit-guard-test`).output();
      assert(run.success, decoder.decode(run.stderr));
    } finally {
      Deno.removeSync(dir, { recursive: true });
    }
  },
});
