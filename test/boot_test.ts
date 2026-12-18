/**
 * scripts/boot.sh, launchd's start: it goes back to the last good commit when
 * a newer one keeps exiting (docs/design/update-rollback.md). Run with a fake
 * deno that records where it was started and exits.
 */

import { assert, assertEquals } from "@std/assert";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { readRolledBack } from "../src/deploy-dir.ts";

const SCRIPT = join(import.meta.dirname!, "..", "scripts", "boot.sh");
const GOOD = "1111111111111111111111111111111111111111";
const BAD = "2222222222222222222222222222222222222222";

function rig(options: { good?: string | null; current?: string } = {}) {
  const dir = Deno.makeTempDirSync({ prefix: "helm-boot-" });
  const deploy = join(dir, ".deploy");
  for (const commit of [GOOD, BAD]) {
    Deno.mkdirSync(join(deploy, commit), { recursive: true });
    Deno.writeTextFileSync(join(deploy, commit, "main.ts"), "");
  }
  Deno.symlinkSync(options.current ?? BAD, join(deploy, "current"));
  const good = options.good === undefined ? GOOD : options.good;
  if (good) Deno.symlinkSync(good, join(deploy, "good"));
  // Records the directory it was started in, under the commit's name.
  const deno = join(dir, "deno");
  Deno.writeTextFileSync(
    deno,
    `#!/bin/sh\nbasename "$(pwd -P)" >>"${dir}/started"\nexit 1\n`,
  );
  Deno.chmodSync(deno, 0o755);
  // A stand-in for osascript, so no real notification is posted.
  const bin = join(dir, "bin");
  Deno.mkdirSync(bin);
  Deno.writeTextFileSync(
    join(bin, "osascript"),
    `#!/bin/sh\necho posted >>"${dir}/notified-log"\n`,
  );
  Deno.chmodSync(join(bin, "osascript"), 0o755);
  const log = join(dir, "helm.log");
  Deno.writeTextFileSync(log, "starting\nTypeError: boom\n");
  return {
    dir,
    deploy,
    boot: (env: Record<string, string> = {}) =>
      new Deno.Command("/bin/sh", {
        args: [SCRIPT, deno, "start", log],
        cwd: dir,
        env: { PATH: `${bin}:/usr/bin:/bin`, ...env },
        stderr: "piped",
      }).outputSync(),
    started: () =>
      Deno.readTextFileSync(join(dir, "started")).trim().split("\n"),
    current: () => Deno.readLinkSync(join(deploy, "current")),
    notifications: () =>
      existsSync(join(dir, "notified-log"))
        ? Deno.readTextFileSync(join(dir, "notified-log")).trim().split("\n")
          .length
        : 0,
    remove: () => Deno.removeSync(dir, { recursive: true }),
  };
}

Deno.test("a commit that exits three times is rolled back to good, which is told why", () => {
  const r = rig();
  try {
    for (let i = 0; i < 4; i++) r.boot();
    assertEquals(r.started(), [BAD, BAD, BAD, GOOD]);
    assertEquals(r.current(), GOOD);
    const back = readRolledBack(r.dir)!;
    assertEquals([back.bad, back.good, back.boots], [BAD, GOOD, 3]);
    assert(back.log.includes("TypeError: boom"));
    assertEquals(r.notifications(), 0);
    // Then good starts as usual.
    r.boot();
    assertEquals(r.started().at(-1), GOOD);
  } finally {
    r.remove();
  }
});

Deno.test("good itself is never moved: it notifies once and keeps starting", () => {
  const r = rig({ current: GOOD });
  try {
    for (let i = 0; i < 6; i++) r.boot();
    assertEquals(new Set(r.started()), new Set([GOOD]));
    assertEquals(r.current(), GOOD);
    assertEquals(readRolledBack(r.dir), null);
    assertEquals(r.notifications(), 1);
  } finally {
    r.remove();
  }
});

Deno.test("with no good commit, nothing is rolled back", () => {
  const r = rig({ good: null });
  try {
    for (let i = 0; i < 5; i++) r.boot();
    assertEquals(r.current(), BAD);
    assertEquals(readRolledBack(r.dir), null);
    assertEquals(r.notifications(), 1);
  } finally {
    r.remove();
  }
});

Deno.test("starts outside the window do not count", () => {
  const r = rig();
  try {
    const old = Math.floor(Date.now() / 1000) - 3600;
    Deno.writeTextFileSync(
      join(r.deploy, "boots"),
      `${BAD} ${old}\n${BAD} ${old}\n${BAD} ${old}\n`,
    );
    r.boot();
    r.boot();
    assertEquals(r.current(), BAD);
  } finally {
    r.remove();
  }
});
